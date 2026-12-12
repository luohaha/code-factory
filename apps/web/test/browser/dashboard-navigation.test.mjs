import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import { createServer } from 'vite';

import { detailFixture } from './fixtures/requirement-detail.mjs';

let server;
let browser;
let baseUrl;

before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  baseUrl = server.resolvedUrls.local[0];
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
}, { timeout: 120_000 });

after(async () => {
  await browser?.close();
  await server?.close();
});

for (const [locale, width] of [['zh-CN', 320], ['en', 1280]]) {
  void test(`usage separates account limits from filtered token counts (${locale})`, async (t) => {
    const context = await browser.newContext({ locale, viewport: { width, height: 900 } });
    t.after(() => context.close());
    context.setDefaultTimeout(15_000);
    const data = detailFixture();
    const zh = locale === 'zh-CN';
    const requests = [];
    let usedPercent = 35;
    let extraTokens = 0;
    await context.addInitScript(() => {
      window.EventSource = class extends EventTarget {
        constructor() {
          super();
          queueMicrotask(() => this.onopen?.(new Event('open')));
        }
        close() {}
      };
    });
    await context.route('**/api/**', (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (!pathname.startsWith('/api/usage/')) return route.fulfill({ json: data.reply(pathname) });
      requests.push(pathname);
      if (pathname.startsWith('/api/usage/quotas')) {
        if (route.request().method() === 'POST' && pathname.endsWith('/refresh')) usedPercent++;
        return route.fulfill({ json: { providers: [
          { provider: 'codex', refreshedAt: new Date().toISOString(), status: 'available',
            windows: [{ minutes: 10080, usedPercent, resetsAt: new Date(Date.now() + 3600000).toISOString() }] },
          { provider: 'claude-code', refreshedAt: null, status: 'unavailable', windows: [] },
        ] } });
      }
      const days = Number(searchParams.get('days'));
      const input = (searchParams.get('provider') === 'codex' ? 300 : 500) + extraTokens;
      const total = { recorded: 1, runs: 2, input, output: days, cached: 80 };
      const empty = { recorded: 0, runs: 0, input: 0, output: 0, cached: 0 };
      return route.fulfill({ json: {
        total, timeZone: 'UTC',
        daily: Array.from({ length: days }, (_, i) => ({
          date: new Date(Date.UTC(2026, 10, i + 1)).toISOString().slice(0, 10), ...(i === 0 ? total : empty),
        })),
        models: [{ key: 'a', label: 'test-model', provider: 'codex', ...total }],
        roles: [{ key: 'reviewer', label: 'reviewer', ...total }],
        requirements: [{ key: data.requirement.id, label: data.requirement.title, ...total }],
      } });
    });
    const page = await context.newPage();
    await page.goto(baseUrl);
    await page.getByRole('heading', { name: data.requirement.title }).waitFor();
    assert.equal(requests.length, 0);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button(zh ? '用量统计' : 'Usage').click();
    await page.getByText('35%', { exact: true }).waitFor();
    await page.getByText(zh ? /暂时无法获取额度/ : /Quota unavailable/).waitFor();
    await page.getByRole('table').getByText('507').waitFor();
    await page.locator('[data-slot=chart] svg.recharts-surface').first().waitFor();
    await page.getByLabel(zh ? '筛选 Agent' : 'Agent filter').selectOption('codex');
    await page.getByRole('table').getByText('307').waitFor();
    await page.getByLabel(zh ? '统计周期' : 'Usage period').selectOption('30');
    await page.getByRole('table').getByText('330').waitFor();
    assert.equal(requests.filter((path) => path.includes('quotas')).length, 1);
    await button(zh ? '按模型' : 'By model').click();
    await page.getByText('test-model').waitFor();
    await button(zh ? '按角色' : 'By role').click();
    await page.getByRole('table').getByText(zh ? '审查 Agent' : 'Reviewer').waitFor();
    await button(zh ? '刷新额度' : 'Refresh quotas').click();
    await page.getByText('36%', { exact: true }).waitFor();
    extraTokens = 10;
    const beforeRefresh = requests.length;
    await button(zh ? '刷新' : 'Refresh').click();
    await page.getByRole('table').getByText('340').waitFor({ timeout: 5_000 });
    await page.getByText('37%', { exact: true }).waitFor();
    await page.getByRole('table').getByText(zh ? '审查 Agent' : 'Reviewer').waitFor();
    assert.deepEqual(requests.slice(beforeRefresh).sort((a, b) => a.localeCompare(b)),
      ['/api/usage/quotas/refresh', '/api/usage/statistics']);
    await button(zh ? '按需求' : 'By requirement').click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await button(data.requirement.title).click();
    await page.getByRole('dialog').getByText(data.requirement.title, { exact: true }).first().waitFor();
  });
}

const views = [
  ['Board', '需求', 'Requirements', '需求工作流'],
  ['Sessions', '会话', 'RD Agent Sessions', 'RD Agent 会话'],
  ['Tree', '关系', 'Requirement tree', '需求关系'],
  ['PRs', 'PR', 'Pull Requests', 'Pull Request'],
  ['Workspaces', '工作区', 'Workspaces', '工作区'],
  ['Timers', '定时', 'Scheduled wake-ups', '定时唤醒'],
  ['Board', '需求', 'Requirements', '需求工作流'],
];

const removedCopy = {
  Board: [/Session assigned, not started|Working or awaiting PR events/, /会话已绑定，尚未开始|正在执行任务或等待 PR 事件/],
  Sessions: [/Session assigned, no Run yet/, /会话已绑定，尚无运行记录/],
  Tree: [/Matches are shown with their ancestors for context/, /匹配项会连同祖先需求一起显示/],
  PRs: [/Closed without being merged/, /已关闭且未合并/],
  Workspaces: [/No Requirements are doing/, /没有进行中的需求/],
  Timers: [/Waiting for the next scheduled wake-up/, /等待下一次定时唤醒/],
};

for (const locale of ['en', 'zh-CN']) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 768, height: 1024 }, { width: 1280, height: 900 }]) {
    void test(`dashboard navigation and tools remain clickable (${locale}, ${viewport.width}px)`, async (t) => {
      const mobile = viewport.width < 768;
      const context = await browser.newContext({ locale, viewport, isMobile: mobile, hasTouch: mobile });
      t.after(() => context.close());
      context.setDefaultTimeout(10_000);
      await context.addInitScript(() => {
        window.EventSource = class extends EventTarget {
          constructor() {
            super();
            queueMicrotask(() => this.onopen?.(new Event('open')));
          }
          close() {}
        };
      });
      const data = detailFixture();
      await context.route('**/api/**', (route) => route.fulfill({ json: data.reply(new URL(route.request().url()).pathname) }));
      const page = await context.newPage();
      await page.goto(baseUrl);
      await page.getByRole('heading', { name: data.requirement.title, exact: true }).waitFor();

      const chinese = locale === 'zh-CN';
      const navigation = page.getByRole('navigation', { name: chinese ? '主导航' : 'Main navigation', exact: true });
      await page.getByRole('heading', { name: chinese ? '待确认' : 'To confirm', exact: true }).waitFor();
      assert.equal(await navigation.evaluate((nav) => nav.scrollWidth <= nav.clientWidth), true);
      if (viewport.width >= 1280) {
        const workspace = page.locator('main > header').getByTitle('/demo/code-factory', { exact: true });
        assert.equal(await workspace.innerText(), 'code-factory');
        const buttons = await navigation.getByRole('button').all();
        assert.equal(buttons.length, 7);
        const tops = await Promise.all(buttons.map((button) => button.evaluate((el) => el.getBoundingClientRect().top)));
        assert.equal(new Set(tops).size, 1);
      }
      for (const [englishButton, chineseButton, englishTitle, chineseTitle] of views) {
        await navigation.getByRole('button', { name: chinese ? chineseButton : englishButton, exact: true }).click();
        await page.getByRole('heading', { name: chinese ? chineseTitle : englishTitle, exact: true }).waitFor();
        assert.equal(await page.getByText(removedCopy[englishButton][chinese ? 1 : 0]).count(), 0, englishButton);
      }

      const header = page.locator('main > header');
      const bounds = await header.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= viewport.width);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      for (const button of await header.getByRole('button').all()) {
        if (await button.evaluate((element) => Boolean(element.closest('nav')))) continue;
        const box = await button.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, await button.innerText());
        assert.ok(box.y >= 0 && box.y + box.height <= bounds.y + bounds.height);
        if (await button.isEnabled()) {
          assert.equal(await button.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          }), true, `Toolbar button is covered: ${await button.getAttribute('aria-label') ?? await button.innerText()}`);
        }
      }

      await header.getByRole('button', { name: chinese ? 'Agent Manager 配置' : 'Agent Manager configuration', exact: true }).click();
      await page.getByRole('dialog').getByRole('heading', { name: chinese ? 'Agent Manager 配置' : 'Agent Manager configuration', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await header.getByRole('button', { name: chinese ? '新建需求' : 'New requirement', exact: true }).click();
      await page.getByRole('dialog').getByRole('heading', { name: chinese ? '新建需求' : 'New requirement', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });

      await header.getByRole('button', { name: chinese ? '切换语言' : 'Switch language', exact: true }).click();
      const switchedNavigation = page.getByRole('navigation', { name: chinese ? 'Main navigation' : '主导航', exact: true });
      for (const [englishButton, chineseButton, englishTitle, chineseTitle] of views.slice(0, 2)) {
        const button = switchedNavigation.getByRole('button', { name: chinese ? englishButton : chineseButton, exact: true });
        if (mobile) await button.tap();
        else await button.click();
        await page.getByRole('heading', { name: chinese ? englishTitle : chineseTitle, exact: true }).waitFor();
      }
    });
  }
}
