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

async function phoneFixture(t, { idleCount = 0, timersFail = false } = {}) {
  const context = await browser.newContext({
    locale: 'zh-CN', viewport: { width: 393, height: 659 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce',
  });
  t.after(() => context.close());
  context.setDefaultTimeout(10_000);
  const data = detailFixture();
  const active = data.requirement;
  const old = {
    ...active, id: 'req_old', title: '很早以前创建的任务', status: 'waiting_confirmation',
    createdAt: new Date(Date.now() - 14 * 86400000).toISOString(),
    session: { ...active.session, id: 'ses_old', requirementId: 'req_old', state: 'failed', lastError: '验证失败' },
  };
  const idle = Array.from({ length: idleCount }, (_, i) => ({
    ...active, id: 'req_idle_' + i, title: '未开始的任务 ' + i, status: 'todo',
    session: { ...active.session, id: 'ses_idle_' + i, state: 'idle', requirementId: 'req_idle_' + i },
  }));
  const messages = Array.from({ length: 24 }, (_, i) => ({
    id: 'msg_' + i, sequence: i + 1, requirementId: active.id, sourceRequirementId: null,
    body: '进度更新 ' + i + ' 已检查导入设置和回滚情况。', attachments: [], author: 'rd_agent', createdAt: active.createdAt,
  }));
  const requests = [];
  await context.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      constructor() {
        super();
        window.testStream = this;
        queueMicrotask(() => this.onopen?.(new Event('open')));
      }
      close() {}
    };
  });
  await context.route('**/api/**', route => {
    const { pathname, searchParams } = new URL(route.request().url());
    requests.push({ pathname, searchParams, method: route.request().method() });
    if (pathname === '/api/requirements') return route.fulfill({ json: { items: [...idle, active, old] } });
    if (timersFail && pathname.endsWith('/timers')) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    if (pathname === '/api/search') return route.fulfill({ json: {
      items: [{ requirementId: active.id, kind: 'message', excerpt: '匹配的历史消息' }],
    } });
    if (pathname.endsWith('/messages')) {
      const after = Number(searchParams.get('after'));
      const items = messages.filter(item => item.sequence > after).slice(-Number(searchParams.get('limit')));
      return route.fulfill({ json: { items, hasMore: false } });
    }
    if (pathname.endsWith('/reply')) return route.fulfill({ status: 503, json: { error: '未收到发送回执' } });
    return route.fulfill({ json: data.reply(pathname) });
  });
  const page = await context.newPage();
  await page.goto(baseUrl);
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  await button(/执行中 1/).waitFor();
  return { page, button, requests, active, old, messages, data };
}

async function deliver(page, data, message) {
  const event = data.managerEvent('message.created', { message, requirement: data.requirement });
  await page.evaluate(event => {
    window.testStream.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }));
  }, event);
}

void test('phone inbox deduplicates live messages, persists unread and opens at the first unread row', async t => {
  const { page, button, active, messages, data } = await phoneFixture(t);
  const incoming = Array.from({ length: 16 }, (_, i) => ({
    ...messages.at(-1), sequence: 25 + i, id: 'msg_live_' + i, body: '需要阅读的消息 ' + i,
  }));
  const human = { ...incoming[0], sequence: 41, id: 'msg_human', author: 'human', body: '我发的消息' };
  messages.push(...incoming, human);
  for (const msg of [...incoming, incoming[0], human]) await deliver(page, data, msg);
  await button('处理中心').tap();
  await button(/1 未读/).waitFor();
  await page.getByText('16 条未读消息').waitFor();
  assert.equal(await page.getByRole('article').count(), 2);
  await button(/1 未读/).tap();
  assert.equal(await page.getByRole('article').count(), 1);
  await page.reload();
  await button('会话').tap();
  await button(/执行中 1/).tap();
  await page.getByText('16 条未读消息').waitFor();
  await page.getByRole('heading', { name: active.title }).tap();
  await button('对话').waitFor();
  await button('返回看板').tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('16 条未读消息').waitFor();
  await button('处理中心').tap();
  await page.getByRole('heading', { name: active.title }).tap();
  const dialog = page.getByRole('dialog');
  const divider = dialog.getByText('以下是未读消息');
  await divider.waitFor();
  const bounds = await dialog.locator('[data-slot=scroll-area-viewport]').boundingBox();
  const first = await dialog.getByText(incoming[0].body, { exact: true }).boundingBox();
  assert.ok(first.y >= bounds.y && first.y < bounds.y + 100);
  await page.waitForFunction(() => {
    const text = document.querySelector('.phone-board')?.textContent;
    return text.includes('条未读消息') && !text.includes('16 条未读消息');
  });
  await button('返回底部').tap();
  await page.waitForFunction(() => !document.querySelector('.phone-board')?.textContent.includes('条未读消息'));
  await button('返回看板').tap();
  await dialog.waitFor({ state: 'hidden' });
  await button(/0 未读/).waitFor();
  await deliver(page, data, incoming[0]);
  assert.equal(await button(/0 未读/).isVisible(), true);
});

void test('phone inbox checks inactive conversations after returning from a resumed task', async t => {
  const { page, button, active, old, messages } = await phoneFixture(t);
  await button(/执行中 1/).tap();
  await page.getByRole('heading', { name: active.title }).tap();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(messages.at(-1).body).waitFor();
  old.updatedAt = new Date().toISOString();
  await page.route('**/api/requirements/req_old/messages*', route => route.fulfill({ json: {
    items: [{ ...messages[0], requirementId: old.id, createdAt: old.updatedAt, body: '离线时收到的回复' }], hasMore: false,
  } }));
  const catchUp = page.waitForRequest(req => new URL(req.url()).searchParams.get('after') === '24');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await catchUp;
  await button('返回看板').tap();
  await dialog.waitFor({ state: 'hidden' });
  await button('处理中心').tap();
  await page.getByText('1 条未读消息').waitFor();
  assert.equal(await page.getByRole('article').count(), 1);
});

void test('phone quick replies append to a draft and preserve attachments across inbox tasks without sending', async t => {
  const { page, button, old, active, messages, data, requests } = await phoneFixture(t);
  const extra = { ...messages.at(-1), id: 'msg_inbox', sequence: 25, body: '有新的进展' };
  messages.push(extra);
  await deliver(page, data, extra);
  await button('处理中心').tap();
  await button('处理第一项').tap();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(old.title, { exact: true }).first().waitFor();
  const input = dialog.locator('textarea');
  await button('完成').waitFor();
  assert.equal(await button(/^(继续执行|重新检查)$/).count(), 0);
  await input.fill('请保留现有接口');
  await button('消息工具').tap();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('fixture'),
  });
  assert.equal(await button(/^(继续执行|重新检查)$/).count(), 0);
  await button('总结进展').tap();
  const combined = '请保留现有接口\n请总结当前进展、遇到的阻碍和剩余工作。';
  assert.equal(await input.inputValue(), combined);
  await dialog.getByText('notes.txt').waitFor();
  await button('下一项').tap();
  await dialog.getByText(active.title, { exact: true }).first().waitFor();
  assert.equal(await input.inputValue(), '');
  await button('消息工具').tap();
  assert.equal(await button(/^(继续执行|重新检查)$/).count(), 0);
  await button('补充测试').tap();
  assert.equal(await input.inputValue(), '请为本次改动补充回归测试并运行。');
  await button('下一项').tap();
  await dialog.getByText(old.title, { exact: true }).first().waitFor();
  await dialog.getByText('notes.txt').waitFor();
  assert.equal(await input.inputValue(), combined);
  assert.equal(requests.filter(request => request.method === 'POST').length, 0);
  await page.goBack();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: '处理中心' }).waitFor();
});

void test('phone board remembers its creation range per Manager and keeps older tasks in the inbox', async t => {
  const { page, button, old } = await phoneFixture(t);
  const oldRow = page.getByRole('heading', { name: old.title });
  const range = page.getByLabel('创建时间范围');
  const search = button('搜索');
  await page.getByText('最近 7 天', { exact: true }).waitFor();
  assert.equal(await range.count(), 0);
  assert.equal(await oldRow.count(), 0);
  await button('处理中心').tap();
  await oldRow.waitFor();
  await search.tap();
  assert.equal(await range.count(), 0);
  await search.tap();
  await button('需求').tap();
  await search.tap();
  assert.equal(await range.inputValue(), '7d');
  assert.deepEqual(await range.locator('option').allTextContents(),
    ['最近 24 小时', '最近 7 天', '最近 30 天', '最近 90 天', '全部时间']);
  await range.selectOption('30d');
  await oldRow.waitFor();
  await search.tap();
  await range.waitFor({ state: 'hidden' });
  await page.reload();
  await oldRow.waitFor();
  await page.getByText('最近 30 天', { exact: true }).waitFor();
  await button('会话').tap();
  await search.tap();
  assert.equal(await range.inputValue(), 'all');
  await range.selectOption('1d');
  await search.tap();
  await button('需求').tap();
  await search.tap();
  assert.equal(await range.inputValue(), '30d');
  await range.selectOption('1d');
  await oldRow.waitFor({ state: 'hidden' });
  await range.selectOption('all');
  await oldRow.waitFor();

  await page.evaluate(() => localStorage.setItem('code-factory.agent-manager-url', 'http://localhost:4311'));
  await page.reload();
  await button(/执行中 1/).waitFor();
  await search.tap();
  assert.equal(await range.inputValue(), '7d');
  await page.evaluate(() => localStorage.removeItem('code-factory.agent-manager-url'));
  await page.reload();
  await oldRow.waitFor();
  await search.tap();
  assert.equal(await range.inputValue(), 'all');
});

void test('phone views have independent filters and scroll positions and share visible previews', async t => {
  const { page, button, active, requests, messages } = await phoneFixture(t, { idleCount: 12 });
  await button('搜索').tap();
  await page.getByLabel('筛选 Agent').selectOption('codex');
  await page.getByLabel('创建时间范围').selectOption('all');
  await button('搜索').tap();
  await button(/执行中 1/).tap();
  await page.getByText(messages.at(-1).body).waitFor();
  await button(/全部 14/).tap();
  await page.evaluate(() => window.scrollTo(0, 460));
  await button('会话').tap();
  const retry = button('重试原会话');
  await retry.waitFor();
  const box = await retry.boundingBox();
  assert.ok(box.height >= 44 && box.y + box.height < 600);
  assert.equal(await page.getByLabel('筛选 Agent').isVisible(), false);
  await button(/执行中 1/).tap();
  await page.getByRole('heading', { name: active.title }).waitFor();
  await button('需求').tap();
  await page.waitForFunction(() => Math.abs(scrollY - 460) < 2);
  assert.equal(await button(/全部 14/).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByLabel('筛选 Agent').inputValue(), 'codex');
  await button('会话').tap();
  assert.equal(await button(/执行中 1/).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await page.getByText(messages.at(-1).body).waitFor();
  assert.equal(requests.filter(r => r.searchParams.get('limit') === '1').length, 1);
  await page.getByRole('heading', { name: active.title }).tap();
  await button('对话').waitFor();
});

void test('phone trace and conversation retain separate reading positions while catching up', async t => {
  const { page, button, active, data, messages, requests } = await phoneFixture(t);
  const events = Array.from({ length: 26 }, (_, i) => ({
    ...data.trace[0], id: 'event_' + i, sequence: i + 1, toolCallId: 'tool_' + i, title: '检查任务 ' + i,
  }));
  await page.route('**/trace', route => route.fulfill({ json: { items: events } }));
  await button(/执行中 1/).tap();
  await page.getByRole('heading', { name: active.title }).tap();
  const viewport = page.getByRole('dialog').locator('[data-slot=scroll-area-viewport]');
  const expectTop = top => page.waitForFunction(y => {
    const el = document.querySelector('[data-slot=scroll-area-viewport]');
    return el && Math.abs(el.scrollTop - y) < 2;
  }, top);
  const expectBottom = () => page.waitForFunction(() => {
    const el = document.querySelector('[data-slot=scroll-area-viewport]');
    return el?.scrollTop > 600 && el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  });
  await expectBottom();
  await viewport.evaluate(el => el.scrollTop = 450);
  await button('返回底部').waitFor();
  await button('Agent 执行轨迹').tap();
  await expectBottom();
  await viewport.evaluate(el => el.scrollTop = 220);
  await expectTop(220);
  messages.push({ ...messages.at(-1), id: 'msg_extra', sequence: 25, body: '查看轨迹时的新消息' });
  await button('对话').tap();
  await viewport.getByText('查看轨迹时的新消息').waitFor();
  await expectTop(450);
  assert.ok(requests.some(r => r.searchParams.get('after') === '24'));
  assert.equal(requests.filter(r => r.searchParams.get('limit') === '100' && !r.searchParams.has('after')).length, 1);
  await button('Agent 执行轨迹').tap();
  await expectTop(220);
  await button('对话').tap();
  await expectTop(450);
  await button('返回看板').tap();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('查看轨迹时的新消息').waitFor();
});

void test('phone timer failures keep the board and replies available and a refresh clears the warning', async t => {
  const { page, button, active, messages } = await phoneFixture(t, { timersFail: true });
  await page.getByText('定时唤醒加载失败').waitFor();
  await button(/执行中 1/).tap();
  await page.getByRole('heading', { name: active.title }).tap();
  const dialog = page.getByRole('dialog');
  const input = dialog.locator('textarea');
  await dialog.getByText(messages.at(-1).body).waitFor();
  await input.fill('继续测试');
  messages.push({ ...messages.at(-1), sequence: 25, id: 'msg_catchup', body: '刚刚恢复的消息' });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await dialog.getByText('刚刚恢复的消息').waitFor();
  await dialog.getByText('定时唤醒加载失败').waitFor();
  assert.equal(await button('发送回复').isEnabled(), true);
  await page.route('**/timers', route => route.fulfill({ json: { items: [] } }));
  await dialog.getByRole('button', { name: '刷新' }).tap();
  await dialog.getByRole('alert').waitFor({ state: 'hidden' });
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await dialog.getByText(/最后同步于/).waitFor();
  assert.equal(await button('发送回复').isDisabled(), true);
  await input.fill('断线时修改草稿');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await dialog.getByRole('alert').waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), '断线时修改草稿');
  assert.equal(await button('发送回复').isEnabled(), true);
});

void test('phone board surfaces older failures in range, searches across states, and retains selection on back', async t => {
  const { page, button, active, old, messages } = await phoneFixture(t);
  await button('搜索').tap();
  await page.getByLabel('创建时间范围').selectOption('30d');
  await button('搜索').tap();
  assert.equal(await button(/待处理 1/).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('heading', { name: old.title }).count(), 1);
  assert.equal(await page.getByRole('heading', { name: active.title }).count(), 0);
  await button('搜索').tap();
  await page.locator('input[type="search"]:focus').waitFor();
  await page.getByRole('searchbox').fill('回滚');
  await page.getByText('匹配的历史消息').waitFor();
  const provider = page.getByLabel('筛选 Agent');
  await provider.selectOption('codex');
  await button('搜索').tap();
  assert.equal(await provider.isVisible(), true);
  await provider.selectOption('all');
  await provider.waitFor({ state: 'hidden' });
  await button(/执行中 1/).tap();
  await page.getByText(messages.at(-1).body).waitFor();
  await page.getByRole('heading', { name: active.title }).tap();
  await page.getByRole('dialog').locator('textarea').waitFor();
  await button('Agent 执行轨迹').tap();
  await button('对话').waitFor();
  assert.equal(await page.locator('textarea').count(), 0);
  await button('对话').tap();
  await page.getByRole('dialog').locator('textarea').waitFor();
  await page.goBack();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await button(/执行中 1/).getAttribute('aria-pressed'), 'true');
});

void test('phone composer follows the keyboard, preserves drafts and catches up without replaying sends', async t => {
  const { page, button, active, requests, messages } = await phoneFixture(t);
  await button(/执行中 1/).tap();
  await page.getByRole('heading', { name: active.title }).tap();
  const dialog = page.getByRole('dialog');
  const viewport = dialog.locator('[data-slot=scroll-area-viewport]');
  const input = dialog.locator('textarea');
  const send = button('发送回复');
  await dialog.getByText(messages.at(-1).body).waitFor();
  const atBottom = () => page.waitForFunction(() => {
    const el = document.querySelector('[data-slot=scroll-area-viewport]');
    return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop < 2;
  });
  await atBottom();
  assert.ok((await viewport.boundingBox()).height >= 520);
  assert.ok((await send.boundingBox()).width >= 44);
  assert.equal(await input.evaluate(el => getComputedStyle(el).fontSize), '16px');
  await button('详情').tap();
  await page.waitForFunction(() => document.querySelector('[data-slot=scroll-area-viewport]').scrollTop === 0);
  await button('返回底部').tap();
  await atBottom();
  await input.tap();
  // Model iOS's smaller visual viewport with an unchanged layout viewport.
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { value: 400, configurable: true });
    Object.defineProperty(window.visualViewport, 'offsetTop', { value: 20, configurable: true });
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  await atBottom();
  const composerBottom = () => dialog.locator('.phone-composer').evaluate(el => el.getBoundingClientRect().bottom);
  assert.equal(await composerBottom(), 420);
  assert.ok((await viewport.boundingBox()).height >= 270);
  // Safari's translucent browser controls can reveal the board outside the visual viewport.
  assert.ok(await dialog.evaluate(el => [1, window.innerHeight - 1].every(y =>
    el.contains(document.elementFromPoint(window.innerWidth / 2, y)),
  )));
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'offsetTop', { value: 60, configurable: true });
    window.visualViewport.dispatchEvent(new Event('scroll'));
  });
  assert.equal(await composerBottom(), 460);
  await input.fill('第一行');
  await input.press('Enter');
  assert.equal(await input.inputValue(), '第一行\n');
  const sends = () => requests.filter(item => item.method === 'POST');
  assert.equal(sends().length, 0);
  await send.tap();
  await dialog.getByText('未收到发送回执').waitFor();
  await page.evaluate(() => {
    delete window.visualViewport.height;
    delete window.visualViewport.offsetTop;
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  assert.equal(await composerBottom(), page.viewportSize().height);
  await page.evaluate(() => window.testStream.onerror(new Event('error')));
  await button('重新连接').waitFor();
  assert.equal(await send.isDisabled(), true);
  messages.push({ ...messages.at(-1), id: 'msg_late', sequence: 25, body: '断开期间的消息' });
  await button('重新连接').tap();
  await dialog.getByText('断开期间的消息').waitFor();
  assert.ok(requests.some(item => item.searchParams.get('after') === '24'));
  assert.equal(await input.inputValue(), '第一行\n');
  assert.equal(sends().length, 1);
  messages.push({ ...messages.at(-1), id: 'msg_resume', sequence: 26, body: '回到前台后的消息' });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await dialog.getByText('回到前台后的消息').waitFor();
  await button('返回看板').tap();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: active.title }).tap();
  await page.waitForFunction(() => document.querySelector('textarea')?.value.startsWith('第一行'));
  assert.equal(sends().length, 1);
});

void test('phone task controls support confirmation, attachments, and a successful reply', async t => {
  const { page, button, old, active, messages } = await phoneFixture(t);
  await button('处理中心').tap();
  await page.getByRole('heading', { name: old.title }).tap();
  await button('完成').tap();
  await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).tap();
  await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
  await button('返回看板').tap();
  await button('需求').tap();
  await button(/执行中 1/).tap();
  await page.getByRole('heading', { name: active.title }).tap();
  const input = page.getByRole('dialog').locator('textarea');
  await button('消息工具').tap();
  await button('添加附件').waitFor();
  await button('定时唤醒').waitFor();
  const payloads = [];
  await page.route('**/api/requirements/*/reply', route => {
    const body = route.request().postDataJSON();
    payloads.push(body);
    return route.fulfill({ json: {
      requirement: active,
      message: { ...messages.at(-1), id: 'msg_sent', sequence: 25, author: 'human', body: body.message },
    } });
  });
  await input.fill('请继续验证。');
  await button('发送回复').tap();
  await page.getByLabel('活动与对话').getByText('请继续验证。', { exact: true }).waitFor();
  assert.deepEqual(payloads, [{ message: '请继续验证。', attachmentIds: [] }]);
  await page.waitForFunction(() => document.querySelector('textarea')?.value === '');
  await page.setViewportSize({ width: 852, height: 393 });
  assert.equal((await page.getByRole('dialog').boundingBox()).width, 852);
  await button('返回看板').tap();
  await button('新建需求').tap();
  assert.ok(await button('创建').evaluate(el => el.offsetHeight >= 44));
  assert.equal(await page.locator('#requirement-provider').isVisible(), false);
  await button(/Agent 设置/).tap();
  await page.locator('#requirement-provider').waitFor();
});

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
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1280, height: 900 }]) {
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
      const more = navigation.getByRole('button', { name: chinese ? '更多' : 'More', exact: true });
      const inbox = navigation.getByRole('button', { name: chinese ? '处理中心' : 'Inbox', exact: true });
      if (mobile) {
        await navigation.getByRole('button', { name: chinese ? '需求' : 'Board', exact: true }).waitFor();
        const title = page.getByRole('heading', { name: chinese ? '需求工作流' : 'Requirements', exact: true });
        assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth));
        assert.equal(await page.getByRole('button', { name: chinese ? /执行中 1/ : /Running 1/ }).getAttribute('aria-pressed'), 'true');
        await inbox.tap();
        await page.getByText(chinese ? '暂无待处理任务' : 'All caught up').waitFor();
        await page.getByRole('button', { name: chinese ? /1 执行中/ : /1 Running/ }).tap();
        await page.getByRole('heading', { name: data.requirement.title, exact: true }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      } else {
        await page.getByRole('heading', { name: chinese ? '待确认' : 'To confirm', exact: true }).waitFor();
        assert.equal(await inbox.count(), 0);
        assert.equal(await page.getByLabel(chinese ? '创建时间范围' : 'Created within').inputValue(), '7d');
        const agent = page.getByRole('combobox', { name: chinese ? '筛选 Agent' : 'Agent filter' });
        await agent.selectOption('native-agent');
        assert.equal(await page.getByRole('heading', { name: data.requirement.title }).count(), 0);
        await agent.selectOption('codex');
        await page.getByRole('heading', { name: data.requirement.title }).waitFor();
        assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('code-factory.phone-inbox'))), false);
      }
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
        if (mobile && ['Tree', 'Timers', 'Workspaces'].includes(englishButton)) await more.tap();
        await navigation.getByRole('button', { name: chinese ? chineseButton : englishButton, exact: true }).click();
        await page.getByRole('heading', { name: chinese ? chineseTitle : englishTitle, exact: true }).waitFor();
        assert.equal(await page.getByText(removedCopy[englishButton][chinese ? 1 : 0]).count(), 0, englishButton);
        if (mobile) {
          assert.equal(await page.locator('.phone-board').evaluate(el => el.scrollWidth <= el.clientWidth), true, englishButton);
        } else {
          const agent = page.getByRole('combobox', { name: chinese ? '筛选 Agent' : 'Agent filter' });
          if (['PRs', 'Workspaces'].includes(englishButton)) {
            assert.equal(await agent.count(), 0);
          } else {
            assert.equal(await agent.inputValue(), 'codex');
          }
          if (englishButton !== 'Tree' && viewport.width >= (englishButton === 'Sessions' ? 1280 : 1024)) {
            assert.equal(await page.locator('.kanban-scroll').evaluate(board => board.scrollWidth <= board.clientWidth), true, englishButton);
          }
        }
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

      if (mobile) await more.tap();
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
