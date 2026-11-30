import 'reflect-metadata';
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode,
  HttpException, Injectable, Module, OnModuleDestroy, Param, Post, Req, ServiceUnavailableException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { createHash, timingSafeEqual } from 'node:crypto';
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
`;

@Injectable()
class CatchStore implements OnModuleDestroy {
  private pool?: Pool;
  private local?: DatabaseSync;

  async initialize() {
    if (process.env.DATABASE_URL) {
      this.pool = new Pool({ connectionString: process.env.DATABASE_URL });
      await this.pool.query(schema);
      return;
    }
    if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production.');
    const path = resolve(process.env.FISHING_DATA_DIR || 'data');
    mkdirSync(path, { recursive: true });
    this.local = new DatabaseSync(resolve(path, 'fishing.sqlite'));
    this.local.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    this.local.exec(schema);
  }

  async add(id: string, region: string, personal: boolean, record: Catch) {
    const values = [id, region, Number(personal), JSON.stringify(record)] as const;
    if (this.pool) {
      await this.pool.query(
        'INSERT INTO fishing_catches (id, region, personal, record) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
        [...values],
      );
    } else {
      this.local!.prepare(
        'INSERT INTO fishing_catches (id, region, personal, record) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING',
      ).run(...values);
    }
  }

  async list(region: string, personal: boolean): Promise<Catch[]> {
    const values = [region, Number(personal)] as const;
    const rows = this.pool
      ? (await this.pool.query<{ record: string }>(
        'SELECT record FROM fishing_catches WHERE region = $1 AND personal = $2', [...values],
      )).rows
      : this.local!.prepare('SELECT record FROM fishing_catches WHERE region = ? AND personal = ?').all(...values);
    return rows.map(row => JSON.parse(String(row.record)));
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

function numberField(value: unknown, name: string, minimum: number, integer = true) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum ||
      value > 1_000_000_000 || (integer && !Number.isInteger(value))) {
    throw new BadRequestException(`${name} 값을 확인해 주세요.`);
  }
  return value;
}

@Injectable()
class PrivateCode {
  private failures = new Map<string, { count: number; until: number }>();

  verify(code: unknown, ip: string) {
    const configured = process.env.FISHING_PRIVATE_CODE;
    if (!configured) throw new ServiceUnavailableException('내 기록 설정이 아직 준비 중이에요.');
    const now = Date.now();
    const current = this.failures.get(ip);
    if (current && current.until > now && current.count >= 8) {
      throw new HttpException('입력 횟수를 초과했어요. 잠시 후 다시 시도해 주세요.', 429);
    }
    const digest = (value: string) => createHash('sha256').update(value).digest();
    if (typeof code === 'string' && code.length <= 128 && timingSafeEqual(digest(code), digest(configured))) {
      this.failures.delete(ip);
      return;
    }
    for (const [key, attempt] of this.failures) {
      if (attempt.until <= now) this.failures.delete(key);
    }
    const attempt = this.failures.get(ip) ?? { count: 0, until: now + 15 * 60_000 };
    attempt.count++;
    this.failures.set(ip, attempt);
    throw new ForbiddenException('비공개 코드가 맞지 않아요.');
  }
}

@Controller('api')
class FishingController {
  constructor(private store: CatchStore, private privateCode: PrivateCode) {}

  @Get('health')
  health() {
    return { ok: true };
  }

  @Get('catalog')
  catalog() {
    return { regions, rewards };
  }

  @Post('catches')
  async add(@Body() input: Record<string, unknown>, @Req() request: { ip: string }) {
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
      grade: numberField(input.grade, '등급', 1),
      length: numberField(input.length, '길이', 0.001, false),
      exp: numberField(input.exp, 'EXP', 0),
      price: numberField(input.price, '가격', 0),
      rewards: rewards.map((name, index) => numberField((quantities as unknown[] | undefined)?.[index] ?? 0, name, 0)),
    };
    const personal = input.code !== undefined && input.code !== '';
    if (personal) this.privateCode.verify(input.code, request.ip);
    await this.store.add(input.id, region.id, personal, record);
    return { saved: true };
  }

  @Get('catches/:region')
  async overall(@Param('region') id: string) {
    return { records: await this.store.list(regionById(id).id, false) };
  }

  @Post('catches/:region/private')
  @HttpCode(200)
  async personal(@Param('region') id: string, @Body() input: { code?: unknown }, @Req() request: { ip: string }) {
    const region = regionById(id);
    this.privateCode.verify(input?.code, request.ip);
    return { records: await this.store.list(region.id, true) };
  }
}

@Module({ controllers: [FishingController], providers: [CatchStore, PrivateCode] })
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
