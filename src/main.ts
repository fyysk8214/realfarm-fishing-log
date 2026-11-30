import 'reflect-metadata';
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode,
  HttpException, Injectable, Module, OnModuleDestroy, Param, Post, Req,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';
import { regions, rewards } from './catalog';

type Catch = {
  fish: string;
  hp: number;
  grade: number;
  length: number;
  exp: number;
  price: number;
  rewards: number[];
};

const schema = `
  CREATE TABLE IF NOT EXISTS fishing_catches (
    id TEXT PRIMARY KEY,
    region TEXT NOT NULL,
    personal INTEGER NOT NULL CHECK (personal IN (0, 1)),
    record TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS fishing_catches_scope ON fishing_catches (region, personal);
  CREATE TABLE IF NOT EXISTS fishing_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

@Injectable()
class CatchStore implements OnModuleDestroy {
  private pool?: Pool;
  private local?: DatabaseSync;
  private ownerSecret!: string;

  async initialize() {
    if (process.env.DATABASE_URL || process.env.PGHOST) {
      this.pool = new Pool({ connectionString: process.env.DATABASE_URL });
      await this.pool.query(schema);
      await this.pool.query('ALTER TABLE fishing_catches ADD COLUMN IF NOT EXISTS owner_key TEXT');
      await this.pool.query('ALTER TABLE fishing_catches ADD COLUMN IF NOT EXISTS player_name TEXT');
    } else {
      if (process.env.NODE_ENV === 'production') throw new Error('PostgreSQL configuration is required in production (DATABASE_URL or PGHOST).');
      const path = resolve(process.env.FISHING_DATA_DIR || 'data');
      mkdirSync(path, { recursive: true });
      this.local = new DatabaseSync(resolve(path, 'fishing.sqlite'));
      this.local.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
      this.local.exec(schema);
      this.local.exec('BEGIN IMMEDIATE');
      try {
        const columns = this.local.prepare('PRAGMA table_info(fishing_catches)').all();
        if (!columns.some(column => column.name === 'owner_key')) this.local.exec('ALTER TABLE fishing_catches ADD COLUMN owner_key TEXT');
        if (!columns.some(column => column.name === 'player_name')) this.local.exec('ALTER TABLE fishing_catches ADD COLUMN player_name TEXT');
        this.local.exec('COMMIT');
      } catch (error) {
        this.local.exec('ROLLBACK');
        throw error;
      }
    }
    await this.query('CREATE INDEX IF NOT EXISTS fishing_catches_owner ON fishing_catches (owner_key, region)');
    await this.query('INSERT INTO fishing_settings (name, value) VALUES (\'owner_secret\', $1) ON CONFLICT (name) DO NOTHING', [randomBytes(32).toString('hex')]);
    const [setting] = await this.query("SELECT value FROM fishing_settings WHERE name = 'owner_secret'");
    this.ownerSecret = String(setting.value);
  }

  private async query(sql: string, values: (string | null)[] = []) {
    if (this.pool) return (await this.pool.query<Record<string, unknown>>(sql, values)).rows;
    return this.local!.prepare(sql.replace(/\$\d+/g, '?')).all(...values);
  }

  ownerKey(player: string, code: string) {
    return createHmac('sha256', this.ownerSecret).update(JSON.stringify([player, code])).digest('hex');
  }

  async add(id: string, region: string, player: string | null, owner: string | null, record: Catch) {
    await this.query(
      'INSERT INTO fishing_catches (id, region, personal, record, player_name, owner_key) VALUES ($1, $2, 0, $3, $4, $5) ON CONFLICT (id) DO NOTHING',
      [id, region, JSON.stringify(record), player, owner],
    );
  }

  async hasOwner(owner: string) {
    return (await this.query('SELECT 1 FROM fishing_catches WHERE owner_key = $1 LIMIT 1', [owner])).length > 0;
  }

  async list(region: string | null, owner?: string): Promise<Catch[]> {
    const filters: string[] = [];
    const values: string[] = [];
    if (region) filters.push('region = $' + values.push(region));
    if (owner) filters.push('owner_key = $' + values.push(owner));
    const rows = await this.query('SELECT record FROM fishing_catches WHERE ' + filters.join(' AND '), values);
    return rows.map(row => JSON.parse(String(row.record)));
  }

  async ranking() {
    const rows = await this.query(`
      SELECT MIN(player_name) AS player, COUNT(*) AS count
      FROM fishing_catches
      WHERE owner_key IS NOT NULL
      GROUP BY owner_key
      ORDER BY COUNT(*) DESC, MIN(player_name), owner_key
      LIMIT 10
    `);
    return rows.map(row => ({ player: String(row.player), count: Number(row.count) }));
  }

  async onModuleDestroy() {
    this.local?.close();
    await this.pool?.end();
  }
}

function regionById(id: unknown) {
  const region = regions.find(region => region.id === id);
  if (!region) throw new BadRequestException('해역을 선택해 주세요.');
  return region;
}

function numberField(value: unknown, name: string, minimum: number, integer = true, maximum = 1_000_000_000) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum ||
      value > maximum || (integer && !Number.isInteger(value))) {
    throw new BadRequestException(`${name} 값을 확인해 주세요.`);
  }
  return value;
}

function credentials(input: { player?: unknown; code?: unknown } | undefined, required: boolean) {
  const player = typeof input?.player === 'string' ? input.player.trim().normalize('NFC') : '';
  const code = typeof input?.code === 'string' ? input.code : '';
  if (!required && !player && !code) return null;
  if (!player || player.length > 32 || !code.trim() || code.length > 128) {
    throw new BadRequestException('레알팜 아이디와 기록실 코드를 함께 입력해 주세요.');
  }
  return { player, code };
}

@Injectable()
class LookupAttempts {
  private failures = new Map<string, { count: number; until: number }>();

  check(ip: string) {
    const now = Date.now();
    const current = this.failures.get(ip);
    if (current && current.until > now && current.count >= 8) {
      throw new HttpException('입력 횟수를 초과했어요. 잠시 후 다시 시도해 주세요.', 429);
    }
  }

  reject(ip: string): never {
    const now = Date.now();
    for (const [key, attempt] of this.failures) {
      if (attempt.until <= now) this.failures.delete(key);
    }
    const attempt = this.failures.get(ip) ?? { count: 0, until: now + 15 * 60_000 };
    attempt.count++;
    this.failures.set(ip, attempt);
    throw new ForbiddenException('이 아이디와 코드로 저장한 기록이 없어요.');
  }
}

@Controller('api')
class FishingController {
  constructor(private store: CatchStore, private attempts: LookupAttempts) {}

  @Get('health')
  health() {
    return { ok: true };
  }

  @Get('catalog')
  catalog() {
    return { regions, rewards };
  }

  @Get('ranking')
  async ranking() {
    return { ranking: await this.store.ranking() };
  }

  @Post('catches')
  async add(@Body() input: Record<string, unknown>) {
    const region = regionById(input?.region);
    if (typeof input.fish !== 'string' || !region.fish.includes(input.fish)) {
      throw new BadRequestException('해역의 물고기 목록에서 이름을 선택해 주세요.');
    }
    if (typeof input.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.id)) {
      throw new BadRequestException('기록 식별자가 올바르지 않아요.');
    }
    const quantities = input.rewards;
    if (quantities !== undefined && (!Array.isArray(quantities) || quantities.length > rewards.length)) {
      throw new BadRequestException('추가 보상 수량을 확인해 주세요.');
    }
    const record: Catch = {
      fish: input.fish,
      hp: numberField(input.hp, '물고기 체력', 1),
      grade: numberField(input.grade, '등급 (1~25)', 1, true, 25),
      length: numberField(input.length, '길이', 0.001, false),
      exp: numberField(input.exp, 'EXP', 0),
      price: numberField(input.price, '가격', 0),
      rewards: rewards.map((name, index) => numberField((quantities as unknown[] | undefined)?.[index] ?? 0, name, 0)),
    };
    const identity = credentials(input, false);
    const owner = identity ? this.store.ownerKey(identity.player, identity.code) : null;
    await this.store.add(input.id, region.id, identity?.player ?? null, owner, record);
    return { saved: true };
  }

  @Get('catches/:region')
  async overall(@Param('region') id: string) {
    return { records: await this.store.list(regionById(id).id) };
  }

  @Get('catches/:region/operator')
  async operator(@Param('region') id: string) {
    const region = regionById(id);
    const player = process.env.FISHING_OPERATOR_ID?.trim().normalize('NFC');
    const code = process.env.FISHING_OPERATOR_CODE;
    if (!player || !code) return { records: [] };
    return { records: await this.store.list(region.id, this.store.ownerKey(player, code)) };
  }

  @Post('catches/:region/private')
  @HttpCode(200)
  async personal(@Param('region') id: string, @Body() input: { player?: unknown; code?: unknown }, @Req() request: { ip: string }) {
    const region = id === 'all' ? null : regionById(id).id;
    const identity = credentials(input, true)!;
    const ip = request.ip;
    this.attempts.check(ip);
    const owner = this.store.ownerKey(identity.player, identity.code);
    if (!await this.store.hasOwner(owner)) this.attempts.reject(ip);
    return { records: await this.store.list(region, owner) };
  }
}

@Module({ controllers: [FishingController], providers: [CatchStore, LookupAttempts] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const express = app.getHttpAdapter().getInstance();
  express.disable('x-powered-by');
  app.use('/api', (_request: unknown, response: { setHeader: (key: string, value: string) => void }, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  if (process.env.FISHING_PROXY_HOPS) app.set('trust proxy', Number(process.env.FISHING_PROXY_HOPS));
  app.useStaticAssets(resolve(__dirname, '../public'));
  app.useStaticAssets(resolve(__dirname, '../node_modules/chart.js/dist'), { prefix: '/charts/' });
  await app.get(CatchStore).initialize();
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT || 3000), '0.0.0.0');
}

bootstrap().catch(error => {
  console.error(error);
  process.exit(1);
});
