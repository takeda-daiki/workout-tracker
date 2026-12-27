// Run: node tests/verify.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

function loadPlaywright() {
  if (process.env.PLAYWRIGHT_MODULE) return require(process.env.PLAYWRIGHT_MODULE);
  try { return require('playwright'); } catch (_) {}
  try { return require('playwright-core'); } catch (_) {}
  return null;
}

const ROOT = path.join(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const cleanPath = (req.url || '/').split('?')[0];
    const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
    const full = path.join(ROOT, rel);
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(full);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(fs.readFileSync(full));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

(async () => {
  // 1. Static JS syntax check
  const jsSource = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  new Function(jsSource);
  console.log('✓ app.js syntax check passed');

  const pw = loadPlaywright();
  if (!pw) {
    console.log('! Playwright not found — skipping browser checks');
    return;
  }

  const server = await startStaticServer();
  let browser;
  try {
    browser = await pw.chromium.launch({
      channel: process.env.BROWSER_CHANNEL || 'msedge',
      headless: true
    });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: 'block'
    });
    await context.route('https://**/*', route => route.abort());

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    const url = `http://127.0.0.1:${server.address().port}/`;
    await page.goto(url);

    // 2. Unit-test nice scale algorithm for crisp integer ticks
    const scaleResults = await page.evaluate(() => {
      const fn = window.__workoutPR.computeNiceScale;
      const cases = [
        [600],
        [580, 590, 600, 610],
        [1200, 1450, 1680],
        [137, 294, 419],
        [10, 12, 15],
        [1, 2, 3],
        [0]
      ];
      return cases.map(vals => ({ vals, scale: fn(vals) }));
    });
    for (const { vals, scale } of scaleResults) {
      assert(scale.ticks.length >= 3 && scale.ticks.length <= 7, `bad tick count for ${vals}: ${scale.ticks}`);
      for (const t of scale.ticks) {
        assert(Number.isInteger(t), `non-integer tick ${t} for ${vals}`);
      }
      const diffs = new Set();
      for (let i = 1; i < scale.ticks.length; i++) diffs.add(scale.ticks[i] - scale.ticks[i - 1]);
      assert.equal(diffs.size, 1, `uneven ticks for ${vals}: ${scale.ticks}`);
    }
    console.log('✓ computeNiceScale crisp integer tick checks passed');

    const checkNoOverflow = async label => {
      const m = await page.evaluate(() => ({ vw: window.innerWidth, sw: document.documentElement.scrollWidth }));
      assert(m.sw <= m.vw, `${label} overflow: ${JSON.stringify(m)}`);
    };

    await checkNoOverflow('home empty 390px');

    // 3. Seed past workout (3 days ago: 60kg x 10, 60kg x 9, 60kg x 8 -> single PR 600, total PR 1620)
    const today = await page.locator('#selectedDate').inputValue();
    await page.evaluate(todayStr => {
      const shift = (s, d) => {
        const dt = new Date(s + 'T12:00:00');
        dt.setDate(dt.getDate() + d);
        return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      };
      const payload = {
        version: 1,
        updatedAt: new Date().toISOString(),
        exercises: [
          { id: 'ex_bench', name: 'ベンチプレス', type: 'weighted', muscleGroup: '胸' },
          { id: 'ex_pullup', name: '懸垂', type: 'bodyweight', muscleGroup: '背中' }
        ],
        workouts: {
          [shift(todayStr, -10)]: { ex_bench: [{ weight: 55, reps: 10, done: true }, { weight: 55, reps: 9, done: true }] },
          [shift(todayStr, -6)]: { ex_bench: [{ weight: 57.5, reps: 10, done: true }, { weight: 57.5, reps: 9, done: true }, { weight: 57.5, reps: 8, done: true }] },
          [shift(todayStr, -3)]: { ex_bench: [{ weight: 60, reps: 10, done: true }, { weight: 60, reps: 9, done: true }, { weight: 60, reps: 8, done: true }] }
        },
        restDays: {}
      };
      localStorage.setItem('workoutPRV1', JSON.stringify(payload));
    }, today);
    await page.reload();

    // Verify recovery dashboard & milestone card
    const recoveryText = await page.locator('#recoveryGrid').textContent();
    assert(recoveryText.includes('3日ぶり'), 'expected 3日ぶり in recovery grid: ' + recoveryText);
    assert(recoveryText.includes('回復完了'), 'expected 回復完了 in recovery grid');
    const milestoneText = await page.locator('#milestoneCard').textContent();
    assert(milestoneText.includes('kg'), 'milestone should show kg');
    await checkNoOverflow('home populated 390px');
    console.log('✓ Home recovery dashboard & milestones passed');

    // 4. Open ベンチプレス and verify STAGE 1 -> STAGE 2 PR Challenge Flow!
    await page.locator('#navExercises').click();
    await page.getByRole('button', { name: /ベンチプレス/ }).click();

    const stage1Text = await page.locator('#prChallengeCard').textContent();
    assert(stage1Text.includes('STAGE 1'), 'Expected STAGE 1 on open');
    assert(stage1Text.includes('600 kg'), 'Expected prior single PR 600 kg: ' + stage1Text);
    await checkNoOverflow('exercise stage1 390px');

    // Type Set 1: 62.5 kg x 10 reps = 625 kg (beats 600 kg!)
    const firstSet = page.locator('#setsContainer .set-item').nth(0);
    await firstSet.locator('input').nth(0).fill('62.5');
    await firstSet.locator('input').nth(1).fill('10');
    const liveStage1 = await page.locator('#prChallengeCard').textContent();
    assert(liveStage1.includes('新記録ペース'), 'Expected live PR pace feedback: ' + liveStage1);

    // Tap ✓ on Set 1 -> triggers STAGE 1 NEW RECORD popup & switches to STAGE 2 + adds Set 2!
    await firstSet.locator('.set-done-btn').click();
    assert.equal(await page.locator('#prPopOverlay').isVisible(), true, 'Expected Stage 1 PR popup');
    const pop1Text = await page.locator('#prPopOverlay').textContent();
    assert(pop1Text.includes('1セット最大ボリューム更新'), 'Popup should celebrate Stage 1 PR: ' + pop1Text);
    await page.locator('#prPopClose').click();

    // Verify automatic transition to STAGE 2 with prior total PR 1,620 kg
    const stage2Text = await page.locator('#prChallengeCard').textContent();
    assert(stage2Text.includes('STAGE 2'), 'Expected auto switch to STAGE 2: ' + stage2Text);
    assert(stage2Text.includes('1,620 kg'), 'Expected prior total PR 1,620 kg: ' + stage2Text);
    assert.equal(await page.locator('#setsContainer .set-item').count(), 2, 'Expected Set 2 auto-added');

    // Set 2: pre-filled 62.5kg, enter 9 reps & complete
    const secondSet = page.locator('#setsContainer .set-item').nth(1);
    assert.equal(await secondSet.locator('input').nth(0).inputValue(), '62.5', 'Set 2 should pre-fill weight');
    await secondSet.locator('input').nth(1).fill('9');
    await secondSet.locator('.set-done-btn').click();

    // Add Set 3: 62.5kg x 8 -> total = 625 + 562.5 + 500 = 1,687.5 kg > 1,620 kg -> STAGE 2 PR popup!
    await page.locator('#addSetBtn').click();
    const thirdSet = page.locator('#setsContainer .set-item').nth(2);
    await thirdSet.locator('input').nth(1).fill('8');
    await thirdSet.locator('.set-done-btn').click();

    assert.equal(await page.locator('#prPopOverlay').isVisible(), true, 'Expected Stage 2 Total PR popup');
    const pop2Text = await page.locator('#prPopOverlay').textContent();
    assert(pop2Text.includes('トータルボリューム更新'), 'Popup should celebrate Stage 2 Total PR: ' + pop2Text);
    await page.locator('#prPopClose').click();

    const finalStage2 = await page.locator('#prChallengeCard').textContent();
    assert(finalStage2.includes('DOUBLE PR'), 'Expected DOUBLE PR recognition: ' + finalStage2);
    console.log('✓ Two-stage PR challenge (Stage 1 -> Stage 2 -> Double PR) passed');

    // 5. Verify clean SVG charts: NO set-count labels, NO floating point text, crisp integer Y ticks
    const chartAudit = await page.evaluate(() => {
      const checkSvg = mountId => {
        const svg = document.querySelector(`#${mountId} svg`);
        if (!svg) return { ok: false, reason: 'no svg' };
        const texts = [...svg.querySelectorAll('text')].map(t => t.textContent.trim());
        const hasSetLabel = texts.some(t => t.includes('セット') || t.includes('×'));
        const yTicks = [...svg.querySelectorAll('text[text-anchor="end"]')].map(t => t.textContent.trim());
        const allIntegerY = yTicks.every(t => /^\d[\d,]*$/.test(t));
        return { ok: !hasSetLabel && allIntegerY && yTicks.length >= 3, texts, yTicks, hasSetLabel };
      };
      return {
        single: checkSvg('singleChartMount'),
        total: checkSvg('totalChartMount')
      };
    });
    assert(chartAudit.single.ok, 'Single chart audit failed: ' + JSON.stringify(chartAudit.single));
    assert(chartAudit.total.ok, 'Total chart audit failed: ' + JSON.stringify(chartAudit.total));
    console.log('✓ Clean SVG chart audit passed:', {
      singleYTicks: chartAudit.single.yTicks,
      totalYTicks: chartAudit.total.yTicks
    });

    // 6. Verify Settings screen & GitHub Gist UI renders cleanly without overflow
    await page.locator('#navSettings').click();
    await checkNoOverflow('settings 390px');
    assert(await page.locator('#gistTokenInput').isVisible());
    assert.equal(errors.length, 0, 'Unexpected page errors: ' + errors.join('; '));
    console.log('✓ Settings screen & zero runtime errors passed');

    // 7. Verify reload persistence
    await page.reload();
    const homeSummaryAfterReload = await page.locator('#todaySummaryCard').textContent();
    assert(homeSummaryAfterReload.includes('1 種目'), 'Expected persisted workout after reload');
    assert(homeSummaryAfterReload.includes('🏆 2'), 'Expected 2 PRs counted today: ' + homeSummaryAfterReload);
    console.log('✓ Reload persistence passed');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
})();
