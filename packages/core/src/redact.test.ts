import { describe, expect, it } from 'vitest';
import { RedactionError } from './errors.js';
import { fenceUntrusted } from './fence.js';
import { formatImageEditPrompt } from './formatters.js';
import type { RedactionPolicy } from './redact.js';
import {
  createRedactionLedger,
  redactData,
  redactHost,
  redactOutputPayload,
  redactSelector,
  redactSourcePath,
  redactText,
  redactUrl,
  resolveRedactionRules,
} from './redact.js';
import type { AnnotationSession, ImageAsset, OutputPayload } from './types.js';

const rules = resolveRedactionRules();
const open: RedactionPolicy = { hasRedactionMasks: false };
const png = () => new Blob(['x'], { type: 'image/png' });
const asset = (blob: Blob): ImageAsset => ({
  kind: 'blob',
  blob,
  mime: 'image/png',
  source: 'original-media',
});
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';

describe('redactUrl', () => {
  it('redacts URLs and is idempotent', () => {
    const cases: Array<[string, string]> = [
      ['https://a.com/docs/intro', 'https://a.com/docs/intro'],
      ['https://a.com/x?token=abc&q=hi#frag', 'https://a.com/x?token=REDACTED&q=REDACTED'],
      ['https://a.com/x?flag', 'https://a.com/x?flag'],
      [`https://a.com/x?${JWT}`, 'https://a.com/x?REDACTED'],
      ['https://user:pass@a.com:8443/x', 'https://a.com:8443/x'],
      ['https://a.com/u/bob@corp.com/edit', 'https://a.com/u/REDACTED/edit'],
      ['https://a.com/u/bob%40corp.com/edit', 'https://a.com/u/REDACTED/edit'],
      ['https://a.com/orders/123456', 'https://a.com/orders/REDACTED'],
      ['https://a.com/blog/2026/12/24/post', 'https://a.com/blog/2026/12/24/post'],
      ['https://a.com/o/3f2504e0-4f89-41d3-9a0c-0305e82c3301', 'https://a.com/o/REDACTED'],
      [`https://a.com/reset/${JWT}/go`, 'https://a.com/reset/REDACTED/go'],
      ['https://a.com/c/a1b2c3d4e5f6a7b8', 'https://a.com/c/REDACTED'],
      ['https://a.com/p/iphone-15-pro-review', 'https://a.com/p/iphone-15-pro-review'],
      ['https://a.com/img/logo@2x.png', 'https://a.com/img/logo@2x.png'],
      ['https://a.com/x;jsessionid=ABC123/y', 'https://a.com/x/y'],
      ['https://a.com/%E0%A4%A/x', 'https://a.com/REDACTED/x'],
      ['http://localhost:5173/@fs/home/bob/repo/a.ts', 'http://localhost:5173/@fs/home/REDACTED/repo/a.ts'],
      ['/account?next=/secret#top', '/account?next=REDACTED'],
      ['//cdn.a.com/x?sig=1', '//cdn.a.com/x?sig=REDACTED'],
      ['data:image/png;base64,AAAA', 'data:REDACTED'],
      ['blob:https://a.com/3f2504e0', 'blob:REDACTED'],
      ['mailto:bob@corp.com', 'mailto:REDACTED'],
      ['https://', 'REDACTED'],
      ['about:blank', 'about:blank'],
    ];
    for (const [input, expected] of cases) {
      expect(redactUrl(input, rules), input).toBe(expected);
      expect(redactUrl(expected, rules), `idempotent: ${input}`).toBe(expected);
    }
  });

  it('follows configured rules', () => {
    const custom = resolveRedactionRules({
      keepQueryParams: ['tab'],
      keepHash: true,
      isSensitivePathSegment: (s) => s === 'acme',
    });
    expect(redactUrl('https://a.com/acme/x?tab=2&id=3#top', custom)).toBe(
      'https://a.com/REDACTED/x?tab=2&id=REDACTED#top',
    );
  });
});

describe('redactHost', () => {
  it('redacts host strings', () => {
    const cases: Array<[string, string]> = [
      ['ads.example.com', 'ads.example.com'],
      ['https://u:p@pay.example.com:8443/x?y=1', 'pay.example.com:8443'],
      ['a1b2c3d4e5f6a7b8.sandbox.example.com', 'REDACTED.sandbox.example.com'],
      ['not a host', 'REDACTED'],
    ];
    for (const [input, expected] of cases) {
      expect(redactHost(input), input).toBe(expected);
    }
  });
});

describe('redactSourcePath', () => {
  it('strips machine prefixes and redacts source paths idempotently', () => {
    const cases: Array<[string, string]> = [
      ['src/app/page.tsx', 'src/app/page.tsx'],
      ['src/features/Users/index.tsx', 'src/features/Users/index.tsx'],
      ['src/pages/home/index.ts', 'src/pages/home/index.ts'],
      ['./src/./a.ts', 'src/a.ts'],
      ['/Users/bob/secret-client/src/a.tsx', 'src/a.tsx'],
      ['/Users/bob/notes.md', 'notes.md'],
      ['/Users/bob', 'REDACTED'],
      ['/home/bob/repo/packages/ui/a.ts', 'packages/ui/a.ts'],
      ['~/repo/src/a.ts', 'src/a.ts'],
      ['/root/repo/src/a.ts', 'src/a.ts'],
      ['/srv/build/thing.ts', 'thing.ts'],
      ['C:\\Users\\John Smith\\repo\\src\\a.ts', 'src/a.ts'],
      ['c:/Users/bob/repo/src/a.ts', 'src/a.ts'],
      ['file:///Users/bob/repo/src/a.ts?v=1', 'src/a.ts'],
      ['file:///C:/Users/bob/repo/src/a.ts', 'src/a.ts'],
      ['file:///home/bob/x.ts', 'x.ts'],
      ['webpack://app/./src/a.ts?abcd', 'src/a.ts'],
      ['http://localhost:3000/@fs/Users/bob/repo/src/a.ts?t=1', 'src/a.ts'],
      ['../../Users/bob/repo/src/a.ts', 'src/a.ts'],
    ];
    for (const [input, expected] of cases) {
      expect(redactSourcePath(input, rules), input).toBe(expected);
      expect(redactSourcePath(expected, rules), `idempotent: ${input}`).toBe(expected);
    }
  });

  it('prefers configured repository roots', () => {
    const custom = resolveRedactionRules({ repoRoots: ['/Users/bob/repo/', '/Users/bob'] });
    expect(redactSourcePath('/Users/bob/repo/web/main.ts', custom)).toBe('web/main.ts');
    expect(redactSourcePath('/Users/bobby/x/main.ts', custom)).toBe('main.ts');
  });
});

describe('redactSelector', () => {
  it('redacts sensitive attributes and ids idempotently', () => {
    const cases: Array<[string, string]> = [
      ['main > div:nth-of-type(2) .btn', 'main > div:nth-of-type(2) .btn'],
      ['[data-testid="save"]', '[data-testid="save"]'],
      ['input[type=email][value="bob@corp.com"]', 'input[type=email][value="REDACTED"]'],
      ['a[href^="/reset?token=abc" i] > b', 'a[href^="REDACTED" i] > b'],
      [`a[title='x\\'] "y']`, 'a[title="REDACTED"]'],
      ['[data-testid="user-bob@corp.com"]', '[data-testid="REDACTED"]'],
      ['#order-1234567 > p', '#REDACTED > p'],
      ['#main-nav', '#main-nav'],
      ['a[href="unterminated', 'REDACTED'],
    ];
    for (const [input, expected] of cases) {
      expect(redactSelector(input, rules), input).toBe(expected);
      expect(redactSelector(expected, rules), `idempotent: ${input}`).toBe(expected);
    }
  });
});

describe('redactText', () => {
  it('redacts URLs, paths, emails and credentials in free text idempotently', () => {
    const cases: Array<[string, string]> = [
      ['见 https://a.com/x?token=abc，然后', '见 https://a.com/x?token=REDACTED，然后'],
      ['(https://a.com/x#y).', '(https://a.com/x).'],
      ['mail bob.lee+x@corp.co.uk now', 'mail REDACTED now'],
      ['at /Users/bob/repo/src/a.ts:12:5', 'at src/a.ts:12:5'],
      ['at /home/bob/x/y.ts', 'at y.ts'],
      ['open C:\\Users\\John Smith\\repo\\src\\a.ts now', 'open src/a.ts now'],
      ['file:///home/bob/x.ts', 'x.ts'],
      ['src/features/Users/list.ts', 'src/features/Users/list.ts'],
      ['Authorization: Bearer abcdefgh12345', 'Authorization: REDACTED REDACTED'],
      ['password=hunter2&x', 'password=REDACTED&x'],
      ['Cookie: sid=1; other=2\nnext', 'Cookie: REDACTED\nnext'],
      [`key ${JWT} end`, 'key REDACTED end'],
      ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'REDACTED'],
      ['/callback?code=xyz', '/callback?code=REDACTED'],
      ['普通文字 3 > 2, 50% & more', '普通文字 3 > 2, 50% & more'],
    ];
    for (const [input, expected] of cases) {
      expect(redactText(input, rules), input).toBe(expected);
      expect(redactText(expected, rules), `idempotent: ${input}`).toBe(expected);
    }
  });

  describe('URLs without a scheme', () => {
    const S = 'SECRETVALUE';

    it('redacts schemeless URLs, paths, queries and hashes idempotently', () => {
      const cases: Array<[string, string]> = [
        [`open /invite#session=${S}`, 'open /invite'],
        [`open /invite#${S}`, 'open /invite'],
        [`Inbox /mail/998877#session=${S}`, 'Inbox /mail/REDACTED'],
        ['Order /orders/123456', 'Order /orders/REDACTED'],
        ['/u/bob@corp.com/edit', '/u/REDACTED/edit'],
        [`./x/123456#${S} ../y#${S}`, './x/REDACTED ../y'],
        [`//cdn.a.com/x?a=1#${S}`, '//cdn.a.com/x?a=REDACTED'],
        [`//host/path#${S}`, '//host/path'],
        [`example.com/cb?token=${S}#${S}`, 'example.com/cb?token=REDACTED'],
        [`localhost:3000?sid=${S}`, 'localhost:3000?sid=REDACTED'],
        [`192.168.1.1:80/x#${S}`, '192.168.1.1:80/x'],
        [`bob:${S}@h.com/x`, 'h.com/x'],
        [`mail/998877#session=${S}`, 'mail/REDACTED'],
        [`@scope/pkg#${S}`, '@scope/pkg'],
        [`mailto:bob@corp.com?body=${S}`, 'mailto:REDACTED'],
        ['mailto:bob%40corp.com', 'mailto:REDACTED'],
        [`?sid=${S}&b=1#${S}`, '?sid=REDACTED&b=REDACTED'],
        [`/x?${S}`, '/x?REDACTED'],
        [`#session=${S}&id=1`, '#session=REDACTED&id=REDACTED'],
        ['#a1b2c3d4e5f6a7', '#REDACTED'],
        [`#/orders/123456?sid=${S}`, '#/orders/REDACTED?sid=REDACTED'],
        [`/x/session=${S}/y`, '/x/session=REDACTED/y'],
        [`/home/inbox/998877#s=${S}`, 'REDACTED'],
      ];
      for (const [input, expected] of cases) {
        expect(redactText(input, rules), input).toBe(expected);
        expect(redactText(expected, rules), `idempotent: ${input}`).toBe(expected);
      }
    });

    it('finds the end of the URL in mixed prose', () => {
      const cases: Array<[string, string]> = [
        [`打开/orders/123456#${S}然后点击`, '打开/orders/REDACTED然后点击'],
        [`访问example.com/x?sid=${S}然后，好`, '访问example.com/x?sid=REDACTED然后，好'],
        ['/orders/1234然后', '/orders/REDACTED然后'],
        ['https://a.com/orders/1234然后', 'https://a.com/orders/REDACTED然后'],
        [`(/x#${S}), "/y#${S}"。`, '(/x), "/y"。'],
        [`/a#k=${S}, /b#k=${S} 和 /c/123456。`, '/a, /b 和 /c/REDACTED。'],
        [`https://a.com/x#${S} /b#${S} c.com/d#${S}`, 'https://a.com/x /b c.com/d'],
        [`/wiki/中文#${S}`, '/wiki/中文'],
        [`?name=张三&sid=${S}`, '?name=REDACTED&sid=REDACTED'],
      ];
      for (const [input, expected] of cases) {
        expect(redactText(input, rules), input).toBe(expected);
        expect(redactText(expected, rules), `idempotent: ${input}`).toBe(expected);
      }
    });

    it('leaves ordinary text alone', () => {
      const safeInputs = [
        '2026 年 12 月报表',
        '2026/12/24 报表 archive/2026/12/24',
        '第 3 章，共 1/123456 页',
        '订单 998877 已发货',
        '24/7 支持，和/或 and/or km/h',
        'TCP/8080 与 ISO/27001',
        'A/B 测试 C/C++ C/C#开发 Node.js/Express',
        '#1234 修复 #ff8800 颜色 #话题 #topic',
        '占比/50% 50%/100%',
        'Chrome/159.0.8154.113 Gecko/20100101',
        'text/html; charset=utf-8',
        'src/components/Button.tsx:12:5',
        '首页 / 商品 /about example.com?真的吗',
      ];
      for (const text of safeInputs) {
        expect(redactText(text, rules), text).toBe(text);
      }
    });

    it('hides a token after a bare hash', () => {
      const cases: Array<[string, string]> = [
        [`open #${S}`, 'open #REDACTED'],
        [`invite#${S}然后`, 'invite#REDACTED然后'],
        [`/invite#${S} page.html#${S}`, '/invite page.html'],
        ['#abcdefgh', '#REDACTED'],
        ['#kXqPzRtW', '#REDACTED'],
        ['#xyz12345', '#REDACTED'],
        ['#SECRET_KEY', '#REDACTED'],
        ['#%53ECRETVALUE', '#REDACTED'],
        ['#my-secretvalue', '#REDACTED'],
        ['#secret_key', '#REDACTED'],
        ['#Secret_Key', '#REDACTED'],
        ['#secret-key', '#REDACTED'],
        ['#SECRET-KEY', '#REDACTED'],
        ['#my_api_key', '#REDACTED'],
        ['#ABCD_EFGH', '#REDACTED'],
      ];
      for (const [input, expected] of cases) {
        expect(redactText(input, rules), input).toBe(expected);
        expect(redactText(expected, rules), `idempotent: ${input}`).toBe(expected);
      }
    });

    it('keeps short tags, numbers and colours', () => {
      const safeHashes = [
        '#话题 #topic #1234 #ff8800',
        '#abcdefg',
        '#getting-started',
        '#Getting-Started',
        '#getting_started',
        '#ff8800cc #123456789',
      ];
      for (const text of safeHashes) {
        expect(redactText(text, rules), text).toBe(text);
      }
    });

    it('does not cut credentials that contain URL characters', () => {
      expect(redactText(`token=abc/def/${S}#x`, rules)).toBe('token=REDACTED');
      expect(redactText(`Authorization: Bearer ab/cd/${S}`, rules)).not.toContain(S);
      expect(redactText(`Cookie: a=1; path=/; x=${S}`, rules)).toBe('Cookie: REDACTED');
    });

    it('honours keepQueryParams and scans a kept hash', () => {
      const custom = resolveRedactionRules({ keepQueryParams: ['token', 'tab'], keepHash: true });
      expect(redactText(`/x?token=1&sid=${S}#sid=${S}&tab=2`, custom)).toBe(
        '/x?token=1&sid=REDACTED#sid=REDACTED&tab=2',
      );
      expect(redactUrl('https://a.com/x#/orders/123456', custom)).toBe(
        'https://a.com/x#/orders/REDACTED',
      );
      expect(redactUrl(`https://a.com/x#a1b2c3d4e5f6a7`, custom)).toBe('https://a.com/x#REDACTED');
    });
  });

  it('stays linear on long hostile input', () => {
    const units = ['a-', '/Users/a b ', '[a=', 'x@y.', '\\\\a', 'C:\\Users\\', 'https://', 'a.a', '?a=', '/', '#a', 'a+', 'a:b@', '//a', 'token=', 'a/', '1-', '\\"password\\":\\"'];
    const cost = (repeats: number) => {
      const start = performance.now();
      for (const unit of units) {
        const text = unit.repeat(repeats);
        redactText(text, rules);
        redactSelector(text, rules);
      }
      return performance.now() - start;
    };
    // Two sizes are compared, not the clock: a shared CI machine is several times slower than a
    // laptop, yet linear work still costs about 4 times as much for 4 times the input, where
    // quadratic work costs 16 times. The best of a few runs leaves out pauses of the machine.
    const best = (repeats: number) => Math.min(...Array.from({ length: 5 }, () => cost(repeats)));
    cost(2500);
    expect(best(10000) / best(2500)).toBeLessThan(8);
  }, 30_000);

  it('works with optional rules argument and redacts escaped-JSON credentials', () => {
    expect(redactText('mail bob@corp.com')).toBe('mail REDACTED');
    const nested = JSON.stringify({
      body: JSON.stringify({
        password: 'abc',
        passwd: '123',
        secret: 'top secret',
        token: 't9x',
        apiKey: 'k_9',
        quotePassword: 'a"b',
        slashPassword: 'abc\\',
        emptyPassword: '',
        user: 'alice',
      }),
    });
    const scrubbed = redactText(nested);
    expect(scrubbed).toContain('\\"password\\":\\"REDACTED\\"');
    expect(scrubbed).toContain('\\"passwd\\":\\"REDACTED\\"');
    expect(scrubbed).toContain('\\"secret\\":\\"REDACTED\\"');
    expect(scrubbed).toContain('\\"token\\":\\"REDACTED\\"');
    expect(scrubbed).toContain('\\"apiKey\\":\\"REDACTED\\"');
    expect(scrubbed).toContain('\\"quotePassword\\":\\"REDACTED\\"');
    expect(scrubbed).toContain('\\"slashPassword\\":\\"REDACTED\\"');
    expect(scrubbed).toContain('\\"user\\":\\"alice\\"');
    expect(scrubbed).toContain('\\"emptyPassword\\":\\"\\"');
    expect(scrubbed).not.toMatch(/abc|123|top secret|t9x|k_9/);
    // Preserves valid outer JSON structure and is idempotent.
    const parsed = JSON.parse(scrubbed) as { body: string };
    expect(JSON.parse(parsed.body)).toMatchObject({
      password: 'REDACTED',
      passwd: 'REDACTED',
      secret: 'REDACTED',
      token: 'REDACTED',
      apiKey: 'REDACTED',
      quotePassword: 'REDACTED',
      slashPassword: 'REDACTED',
      user: 'alice',
    });
    expect(redactText(scrubbed)).toBe(scrubbed);
    // Unescaped JSON with spaces in password value.
    expect(redactText('{"password": "my pass 123", "ok": 1}')).toBe(
      '{"password": "REDACTED", "ok": 1}',
    );
  });

  it('redacts Luhn-valid payment cards while sparing non-Luhn numbers, dates, timestamps, UUIDs and phones', () => {
    const cases: Array<[string, string]> = [
      ['Visa 4532015112830366 charged', 'Visa REDACTED charged'],
      ['Visa 4532 0151 1283 0366 charged', 'Visa REDACTED charged'],
      ['Visa 4532-0151-1283-0366 charged', 'Visa REDACTED charged'],
      ['Amex 3782 822463 10005 ok', 'Amex REDACTED ok'],
      ['Legacy 4000000000006 ok', 'Legacy REDACTED ok'],
      ['Long 4000 0000 0000 0000 006 ok', 'Long REDACTED ok'],
      ['card (4532 0151 1283 0366)', 'card (REDACTED)'],
      ['Qty 2 4532 0151 1283 0366', 'Qty 2 REDACTED'],
      ['Amount 50 4532-0151-1283-0366', 'Amount 50 REDACTED'],
      ['https://shop.example/cards/4532-0151-1283-0366', 'https://shop.example/cards/REDACTED'],
    ];
    for (const [input, expected] of cases) {
      expect(redactText(input)).toBe(expected);
      expect(redactText(expected)).toBe(expected);
    }

    const kept = [
      'Bad check 4532 0151 1283 0367',
      'Zeros 0000 0000 0000 0000',
      'Date 2026-12-29-14-30-05',
      'Compact 20261229143005',
      'Epoch 1700000000004',
      'ISO 2026-12-29T06:11:32.000Z',
      'UUID 45320151-1283-0366-1234-567890123456',
      'Phone (800) 4532-0151-1283-0',
      'Intl +86 4532 0151 1283 0366',
      'TooLong 4532-0151-1283-0366-9999',
    ];
    for (const safe of kept) {
      expect(redactText(safe)).toBe(safe);
    }
  });
});

describe('redactData', () => {
  it('applies key rules at any depth without changing the input', () => {
    const input = {
      surface: { pageUrl: 'https://a.com/x?q=1', pageTitle: 'Mail for bob@corp.com' },
      extras: {
        plugin: {
          list: [{ apiKey: 'k', Access_Token: { v: 1 }, nested: { iframeHost: 'u:p@h.com' } }],
          'bob@corp.com': 'x',
          'amy@corp.com': 'y',
          n: 1,
          ok: true,
          nil: null,
        },
      },
      relativeFilePath: '/Users/bob/repo/src/a.ts',
      fallbackSelector: '[title="Bob"]',
      textSnippet: 'x'.repeat(119) + '😀tail',
    };
    const copy = structuredClone(input);
    expect(redactData(input)).toEqual({
      surface: { pageUrl: 'https://a.com/x?q=REDACTED', pageTitle: 'Mail for REDACTED' },
      extras: {
        plugin: {
          list: [{ apiKey: 'REDACTED', Access_Token: 'REDACTED', nested: { iframeHost: 'h.com' } }],
          REDACTED: 'x',
          'REDACTED#2': 'y',
          n: 1,
          ok: true,
          nil: null,
        },
      },
      relativeFilePath: 'src/a.ts',
      fallbackSelector: '[title="REDACTED"]',
      textSnippet: 'x'.repeat(119),
    });
    expect(input).toEqual(copy);
  });

  it('is safe for __proto__ keys and refuses data it cannot scan', () => {
    const parsed: unknown = JSON.parse('{"__proto__":{"password":"x"}}');
    expect(JSON.stringify(redactData(parsed))).toBe('{"__proto__":{"password":"REDACTED"}}');
    expect(({} as Record<string, unknown>).password).toBeUndefined();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    for (const bad of [loop, { d: new Date() }, { m: new Map() }, { f: () => 1 }, { n: NaN }]) {
      expect(() => redactData(bad)).toThrow(RedactionError);
    }
  });
});

describe('redactOutputPayload', () => {
  const session: Pick<AnnotationSession, 'id' | 'items'> = {
    id: 'session-1',
    items: [
      {
        id: 'i',
        frameId: 'f',
        seq: 1,
        shape: { kind: 'pin', pointPct: { x: 1, y: 2 } },
        comment: 'send to sales@acme.com\nsee https://acme.com/?plan=pro',
        createdAt: 1,
        revision: 0,
        enrichment: {},
      },
    ],
  };

  it('redacts text, including the JSON inside fences', () => {
    const page = { cssSelector: '[title="Bob"]', url: 'https://a.com/?a=1', t: '``` bob@corp.com' };
    const payload: OutputPayload = {
      kind: 'text',
      text: `open https://a.com/?a=1\n\n${fenceUntrusted(page)}\n\nbob@corp.com`,
    };
    const copy = structuredClone(payload);
    const result = redactOutputPayload(payload, open);
    expect(result).toEqual({
      kind: 'text',
      text: `open https://a.com/?a=REDACTED\n\n${fenceUntrusted({
        cssSelector: '[title="REDACTED"]',
        url: 'https://a.com/?a=REDACTED',
        t: '``` REDACTED',
      })}\n\nREDACTED`,
    });
    expect(payload).toEqual(copy);
    expect(redactOutputPayload(result, open)).toEqual(result);
  });

  it('keeps user comments only where the user wrote them', () => {
    const prompt = formatImageEditPrompt(session as AnnotationSession);
    const text = `${prompt}\n\npage says sales@acme.com`;
    const kept = redactOutputPayload({ kind: 'text', text }, { ...open, session });
    expect(kept).toEqual({ kind: 'text', text: `${prompt}\n\npage says REDACTED` });
    const scanned = redactOutputPayload({ kind: 'text', text }, open);
    expect(JSON.stringify(scanned)).not.toContain('acme.com/?plan=pro');

    const comment = session.items[0]!.comment;
    const metadata = { sessionId: 'session-1', items: [{ comment }], pageNote: comment, prompt };
    const multipart = redactOutputPayload(
      { kind: 'multipart', metadata, files: [] },
      { ...open, session },
    );
    expect(multipart).toMatchObject({
      metadata: {
        sessionId: 'session-1',
        items: [{ comment }],
        pageNote: 'send to REDACTED\nsee https://acme.com/?plan=REDACTED',
        prompt,
      },
    });
  });

  it('redacts structured json payloads while preserving user comments and sessionId', () => {
    const comment = session.items[0]!.comment;
    const payload = {
      kind: 'json' as const,
      filename: '../bob@corp.com/export.json',
      data: {
        version: 1,
        sessionId: 'session-1',
        createdAt: '2026-12-29T06:11:32.000Z',
        annotations: [
          {
            seq: 1,
            comment,
            dom: {
              cssSelector: 'input[value="secret@corp.com"]',
              textSnippet: 'Card 4532 0151 1283 0366',
            },
            extras: {
              leak: { apiKey: 'sk-secret', sessionId: 'other-session', pageNote: comment },
            },
          },
        ],
      },
      extraField: 'dropped',
    } as OutputPayload;
    const result = redactOutputPayload(payload, { ...open, session });
    expect(result).toEqual({
      kind: 'json',
      filename: '.._REDACTED_export.json',
      data: {
        version: 1,
        sessionId: 'session-1',
        createdAt: '2026-12-29T06:11:32.000Z',
        annotations: [
          {
            seq: 1,
            comment,
            dom: {
              cssSelector: 'input[value="REDACTED"]',
              textSnippet: 'Card REDACTED',
            },
            extras: {
              leak: {
                apiKey: 'REDACTED',
                sessionId: 'REDACTED',
                pageNote: 'send to REDACTED\nsee https://acme.com/?plan=REDACTED',
              },
            },
          },
        ],
      },
    });
    expect(redactOutputPayload(result, { ...open, session })).toEqual(result);
    expect(() =>
      redactOutputPayload({ kind: 'json', data: [] as never, filename: 'a.json' }, open),
    ).toThrow(RedactionError);
  });

  it('redacts asset links and file names, and drops unknown fields', () => {
    const image = redactOutputPayload(
      {
        kind: 'image',
        image: { kind: 'url', url: 'https://cdn.com/a.png?sig=1', reason: 'cors' },
        filename: '../bob@corp.com/shot.png',
        leak: 'secret',
      } as OutputPayload,
      open,
    );
    expect(image).toEqual({
      kind: 'image',
      image: { kind: 'url', url: 'https://cdn.com/a.png?sig=REDACTED', reason: 'cors' },
      filename: '.._REDACTED_shot.png',
    });
  });

  it('accepts bitmap files only', () => {
    const send = (blob: Blob) =>
      redactOutputPayload(
        { kind: 'multipart', metadata: {}, files: [{ field: 'f', filename: 'a', blob }] },
        open,
      );
    expect(() => send(png())).not.toThrow();
    for (const type of ['application/json', 'text/plain', 'image/svg+xml', '']) {
      expect(() => send(new Blob(['x'], { type }))).toThrow(/Only bitmap images/);
    }
  });

  it('accepts an untyped blob only where an image type is declared', () => {
    const blob = new Blob(['x']);
    const accepted: OutputPayload[] = [
      { kind: 'image', image: asset(blob), filename: 'a' },
      { kind: 'bundle', text: '', annotatedPng: blob, crops: [{ seq: 1, blob }] },
      { kind: 'bundle', text: '', cleanAsset: asset(blob) },
    ];
    for (const payload of accepted) expect(redactOutputPayload(payload, open)).toEqual(payload);
    // Files declare no type, and a name proves nothing about the bytes.
    for (const filename of ['a', 'a.json', 'a.png', 'a.PNG']) {
      const files = [{ field: 'f', filename, blob }];
      expect(() => redactOutputPayload({ kind: 'multipart', metadata: {}, files }, open)).toThrow(
        /Only bitmap images/,
      );
    }
    // A type set on the blob always wins over the file name.
    const json = new Blob(['{}'], { type: 'application/json' });
    const files = [{ field: 'f', filename: 'a.png', blob: json }];
    expect(() => redactOutputPayload({ kind: 'multipart', metadata: {}, files }, open)).toThrow(
      /Only bitmap images/,
    );
  });

  describe('with redaction masks', () => {
    const payloads = (blob: Blob): Array<[string, OutputPayload]> => [
      ['image', { kind: 'image', image: asset(blob), filename: 'a.png' }],
      ['annotatedPng', { kind: 'bundle', text: '', annotatedPng: blob }],
      ['cleanAsset', { kind: 'bundle', text: '', cleanAsset: asset(blob) }],
      ['crops', { kind: 'bundle', text: '', crops: [{ seq: 1, blob }] }],
      ['files', { kind: 'multipart', metadata: {}, files: [{ field: 'f', filename: 'a', blob }] }],
    ];
    const ledger = createRedactionLedger();
    const masked: RedactionPolicy = { hasRedactionMasks: true, isRedactedImage: ledger.has };

    it('blocks an unmarked image in every payload image slot', () => {
      for (const [name, payload] of payloads(png())) {
        expect(() => redactOutputPayload(payload, masked), name).toThrow(RedactionError);
        expect(() => redactOutputPayload(payload, { hasRedactionMasks: true }), name).toThrow(
          /not redrawn/,
        );
        expect(() => redactOutputPayload(payload, open), name).not.toThrow();
      }
    });

    it('passes redrawn images by reference but not copies of them', () => {
      const blob = png();
      ledger.mark(blob);
      for (const [, payload] of payloads(blob)) {
        expect(redactOutputPayload(payload, masked)).toEqual(payload);
      }
      const copy = { kind: 'image', image: asset(blob.slice()), filename: 'a.png' } as const;
      expect(() => redactOutputPayload(copy, masked)).toThrow(RedactionError);
    });

    it('blocks linked images and removes links to the original', () => {
      const image: ImageAsset = { kind: 'url', url: 'https://a.com/a.png', reason: 'cors' };
      expect(() => redactOutputPayload({ kind: 'image', image, filename: 'a' }, masked)).toThrow(
        /cannot be masked/,
      );
      const text = fenceUntrusted({ srcUrl: 'https://a.com/a.png' });
      expect(redactOutputPayload({ kind: 'text', text }, masked)).toEqual({
        kind: 'text',
        text: fenceUntrusted({ srcUrl: 'REDACTED' }),
      });
    });
  });

  it('turns every failure into a RedactionError without the value', () => {
    const rulesThatThrow = {
      isSensitivePathSegment: () => {
        throw new Error('boom');
      },
    };
    const text = 'https://a.com/private';
    const run = () =>
      redactOutputPayload({ kind: 'text', text }, { ...open, rules: rulesThatThrow });
    expect(run).toThrow(RedactionError);
    expect(run).not.toThrow(/private/);
    expect(() => redactOutputPayload(undefined as never, open)).toThrow(RedactionError);
    expect(() => redactOutputPayload({ kind: 'other' } as never, open)).toThrow(RedactionError);
  });
});
