import type { INestApplication } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as compression from 'compression';
import type { AddressInfo } from 'node:net';
import { AiComposeController } from './ai-compose.controller';
import { AiComposeService } from './ai-compose.service';
import { UpsellService } from './upsell.service';
import { DailyReportService } from './daily-report.service';
import { compressUnlessAiStream } from '../ai-stream.util';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * POST /api/ai/compose/agent (app Salo): soạn tin như `POST /ai/compose` nhưng theo AG-UI qua SSE
 * thật, có compression() như main.ts; đóng kết nối thì huỷ lần gọi model.
 */
describe('POST /api/ai/compose/agent (giao thức AG-UI)', () => {
  let app: INestApplication;
  let base: string;
  const seen: { mode?: string; aborted?: boolean } = {};
  let fail = false;

  beforeAll(async () => {
    const compose = {
      runCancellable: async (
        _actor: unknown,
        input: { mode: string },
        signal: AbortSignal,
      ) => {
        seen.mode = input.mode;
        await sleep(300);
        seen.aborted = signal.aborted;
        if (fail)
          throw new BadRequestException('Gõ nội dung cần viết lại trước');
        return { drafts: ['Dạ chị ơi'] };
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AiComposeController],
      providers: [
        { provide: AiComposeService, useValue: compose },
        { provide: UpsellService, useValue: {} },
        { provide: DailyReportService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use(compression({ filter: compressUnlessAiStream }));
    app.use((req: any, _res: unknown, next: () => void) => {
      req.user = {
        id: 1,
        name: 'Admin',
        roles: ['Super Admin'],
        canViewOtherStaffData: true,
      };
      next();
    });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(() => app.close());

  const run = async (compose: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/ai/compose/agent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'Accept-Encoding': 'gzip',
      },
      body: JSON.stringify({
        threadId: 't',
        runId: 'r',
        messages: [],
        forwardedProps: { compose },
      }),
    });
    const text = await res.text();
    return {
      res,
      events: text
        .split('\n\n')
        .filter((f) => f.startsWith('data:'))
        .map((f) => JSON.parse(f.slice(5)) as Record<string, any>),
    };
  };

  it('stream bước, kết quả như endpoint cũ, không nén', async () => {
    const { res, events } = await run({
      mode: 'reply',
      pagePid: 'zlw1',
      tid: 'zlw123456',
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(events.map((e) => e.type)).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'STEP_FINISHED',
      'CUSTOM',
      'RUN_FINISHED',
    ]);
    expect(events[1].stepName).toBe('Đang đọc hội thoại và soạn trả lời');
    expect(events[3]).toMatchObject({
      name: 'salo.compose',
      value: { mode: 'reply', result: { drafts: ['Dạ chị ơi'] } },
    });
    expect(seen).toEqual({ mode: 'reply', aborted: false });
  });

  it('lỗi soạn là RUN_ERROR với thông báo cũ; input sai → 400', async () => {
    fail = true;
    const { events } = await run({
      mode: 'rewrite',
      pagePid: 'zlw1',
      tid: 'zlw123456',
    });
    fail = false;
    expect(events.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      code: '400',
      message: 'Gõ nội dung cần viết lại trước',
    });
    const bad = await fetch(`${base}/api/ai/compose/agent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        threadId: 't',
        runId: 'r',
        forwardedProps: { compose: { mode: 'nope' } },
      }),
    });
    expect(bad.status).toBe(400);
  });

  it('đóng kết nối thì huỷ lần soạn', async () => {
    const controller = new AbortController();
    const pending = fetch(`${base}/api/ai/compose/agent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        threadId: 't',
        runId: 'r',
        forwardedProps: {
          compose: { mode: 'summary', pagePid: 'zlw1', tid: 'zlw123456' },
        },
      }),
      signal: controller.signal,
    })
      .then((r) => r.text())
      .catch(() => null);
    await sleep(100);
    controller.abort();
    await pending;
    await sleep(400);
    expect(seen).toEqual({ mode: 'summary', aborted: true });
  });
});
