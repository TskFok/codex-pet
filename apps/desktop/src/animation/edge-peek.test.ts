import { expect, it } from 'vitest';
import {
  EDGE_CAUGHT_STARTLE_MS,
  EDGE_CAUGHT_SURRENDER_MS,
  EDGE_DUCK_IN_MS,
  EDGE_RECOIL_COOLDOWN_MS,
  EDGE_RECOIL_MS,
  EDGE_TEASE_DELAY_MS,
  EDGE_TRANSITION_MS,
  EdgePeek,
  edgeMaskReference,
  edgeTransform,
} from './edge-peek';

it('进入、途中反向和退出都从当前姿态缓动，最终回到原点', () => {
  const peek = new EdgePeek(() => 0);
  expect(peek.sample(0)).toBeUndefined();
  peek.setState({ side: 'left', dragging: false }, 10);
  expect(peek.sample(10)?.dock).toBe(0);
  const halfway = peek.sample(130)!;
  expect(halfway.dock).toBeCloseTo(-0.875);
  expect(halfway.phase).toBe('duck-in');
  expect(halfway.clipKind).toBe('hide');
  peek.setState({ side: null, dragging: true }, 130);
  expect(peek.sample(130)?.dock).toBe(halfway.dock);
  expect(peek.sample(250)?.dock).toBeCloseTo(-0.109375);
  expect(peek.isActive(369)).toBe(true);
  expect(peek.sample(130 + EDGE_TRANSITION_MS)).toBeUndefined();
});

it('左右姿态以脚下为支点向内倾，深藏时支点落在画布之外', () => {
  const left = new EdgePeek(() => 0);
  const right = new EdgePeek(() => 0);
  left.setState({ side: 'left', dragging: false }, 0);
  right.setState({ side: 'right', dragging: false }, 0);
  const lPose = left.sample(EDGE_DUCK_IN_MS + 100)!;
  const rPose = right.sample(EDGE_DUCK_IN_MS + 100)!;
  expect(lPose.phase).toBe('hiding');
  expect(rPose.phase).toBe('hiding');
  const l = edgeTransform(lPose, 240, 160);
  const r = edgeTransform(rPose, 240, 160);
  expect(l.offsetX).toBe(-r.offsetX);
  expect(l.rotation).toBe(-r.rotation);
  expect(l.rotation).toBeGreaterThan(0);
  expect(120 + l.offsetX * 160).toBeLessThan(-20);
  expect(120 + r.offsetX * 160).toBeGreaterThan(260);
  expect(l.scaleY).toBe(r.scaleY);
});

it('深藏后按两段节奏试探偷瞄与得意坏笑，再缩回并开启下一轮', () => {
  for (const side of ['left', 'right'] as const) {
    // random=0.5 => waitMs = 3400 + 1400 = 4800ms, smugMs = 1400 + 450 = 1850ms
    const peek = new EdgePeek(() => 0.5);
    peek.setState({ side, dragging: false }, 0);
    const reconAt = EDGE_DUCK_IN_MS + 4800; // 5220
    const smugAt = reconAt + 1100; // 6320
    const reconUntil = smugAt + 1850; // 8170

    expect(peek.sample(reconAt - 1)).toMatchObject({
      phase: 'hiding',
      clipKind: 'hide',
      exposure: 0,
    });

    const shyStart = peek.sample(reconAt)!;
    expect(shyStart).toMatchObject({
      phase: 'recon-shy',
      clipKind: 'peek',
      lookDirectionIndex: side === 'left' ? 4 : 12,
    });
    const shyMid = peek.sample(reconAt + 420)!;
    expect(shyMid.exposure).toBeCloseTo(0.34, 2);

    const smugStart = peek.sample(smugAt)!;
    expect(smugStart).toMatchObject({
      phase: 'recon-smug',
      clipKind: 'peek',
      expression: 'smug',
    });
    expect(peek.sample(smugAt + 350)!.exposure).toBeCloseTo(0.54, 2);

    // 结束后缩回深藏并调度下一轮
    expect(peek.sample(reconUntil)!.phase).toBe('hiding');
    expect(peek.sample(reconUntil + 300)!.exposure).toBeCloseTo(0, 2);
    expect(peek.sample(reconUntil + 4799)!.phase).toBe('hiding');
    expect(peek.sample(reconUntil + 4800)!.phase).toBe('recon-shy');
  }
});

it('探头期光标高速扑近会吓得秒缩回并触发冷却，慢速悬停则触发好奇拉锯', () => {
  const peek = new EdgePeek(() => 0);
  peek.setState({ side: 'left', dragging: false }, 0);
  // random=0 => reconAt = 420 + 3400 = 3820
  const reconAt = EDGE_DUCK_IN_MS + 3400;
  expect(peek.sample(reconAt + 400)!.phase).toBe('recon-shy');

  // 建立初始光标位置（距左边缘 140px）
  expect(
    peek.handlePointer(
      { dx: 140, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: false },
      reconAt + 400,
    ).recoiled,
  ).toBe(false);

  // 50ms 内朝左猛扑 40px（速度 800 px/s > 240）=> 触发秒缩回 recoil
  const lungeAt = reconAt + 450;
  const hit = peek.handlePointer(
    { dx: 100, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: false },
    lungeAt,
  );
  expect(hit.recoiled).toBe(true);
  const recoilPeak = peek.sample(lungeAt + 80)!;
  expect(recoilPeak.phase).toBe('recoil');
  expect(recoilPeak.clipKind).toBe('recoil');
  expect(recoilPeak.expression).toBe('surprised');
  expect(recoilPeak.recoilFlash).toBeGreaterThan(0);

  // 缩回后进入深藏与冷却期
  const afterRecoil = peek.sample(lungeAt + EDGE_RECOIL_MS + 40)!;
  expect(afterRecoil.phase).toBe('hiding');

  // 冷却期内再次快速移动不会重复鬼畜触发
  const duringCooldown = peek.handlePointer(
    { dx: 40, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: false },
    lungeAt + EDGE_RECOIL_COOLDOWN_MS - 100,
  );
  expect(duringCooldown.recoiled).toBe(false);

  // 慢速悬停在边缘附近持续超过 EDGE_TEASE_DELAY_MS => 按捺不住好奇拉锯 tease
  const teaseStart = lungeAt + EDGE_RECOIL_COOLDOWN_MS + 100;
  peek.handlePointer(
    { dx: 45, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: false },
    teaseStart,
  );
  expect(peek.sample(teaseStart + 400)!.phase).toBe('hiding');
  peek.handlePointer(
    { dx: 46, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: false },
    teaseStart + EDGE_TEASE_DELAY_MS + 20,
  );
  const teasing = peek.sample(teaseStart + EDGE_TEASE_DELAY_MS + 400)!;
  expect(teasing.phase).toBe('tease');
  expect(teasing.clipKind).toBe('peek');
  expect(teasing.exposure).toBeCloseTo(0.44, 2);
});

it('两段抓包：首次点击惊跳嘴硬缩回，5.5秒内再点切换 wink 认输，紧急提醒始终最高优先', () => {
  const peek = new EdgePeek(() => 0);
  peek.setState({ side: 'right', dragging: true }, 0);
  expect(peek.sample(300)).toMatchObject({ phase: 'preview', exposure: 0.16, breath: 0 });

  peek.setState({ side: 'right', dragging: false }, 1000);
  const hiding = peek.sample(1000 + EDGE_DUCK_IN_MS + 100)!;
  const nextFrame = peek.sample(1000 + EDGE_DUCK_IN_MS + 140)!;
  expect(hiding.breath).not.toBe(nextFrame.breath);
  expect(edgeMaskReference(hiding)).toEqual(edgeMaskReference(nextFrame));

  // 第 1 次点击抓包：startle（惊跳弹起 + 嘴硬缩回）
  const c1 = 2000;
  expect(peek.triggerCaught(c1)).toBe('startle');
  const bounce = peek.sample(c1 + 90)!;
  expect(bounce.phase).toBe('caught-startle');
  expect(bounce.lift).toBeGreaterThan(0.5);
  expect(bounce.expression).toBe('surprised');
  expect(edgeMaskReference(bounce).key).not.toBe(edgeMaskReference(hiding).key);

  // 过渡到后半段后缩回深藏
  peek.sample(c1 + 350);
  expect(peek.sample(c1 + EDGE_CAUGHT_STARTLE_MS + 200)!.phase).toBe('hiding');
  expect(edgeMaskReference(peek.sample(c1 + EDGE_CAUGHT_STARTLE_MS + 200)!)).toEqual(
    edgeMaskReference(hiding),
  );

  // 5.5 秒内第 2 次点击：surrender（大方探身 + wink 认输）
  const c2 = 4000;
  expect(peek.triggerCaught(c2)).toBe('surrender');
  const surrender = peek.sample(c2 + 320)!;
  expect(surrender.phase).toBe('caught-surrender');
  expect(surrender.clipKind).toBe('caught');
  expect(surrender.expression).toBe('wink');
  expect(surrender.exposure).toBeCloseTo(0.78, 2);

  // 紧急提醒立刻抢占
  peek.setUrgent(true, c2 + 500);
  expect(peek.sample(c2 + 800)).toMatchObject({
    phase: 'urgent',
    clipKind: 'caught',
    exposure: 0.96,
  });
  peek.setUrgent(false, c2 + EDGE_CAUGHT_SURRENDER_MS + 100);
  expect(peek.sample(c2 + EDGE_CAUGHT_SURRENDER_MS + 400)).toMatchObject({
    phase: 'hiding',
    exposure: 0,
  });
});

it('深藏潜伏期按节拍吐出单颗小鲸鱼换气泡泡线索', () => {
  const peek = new EdgePeek(() => 0);
  peek.setState({ side: 'left', dragging: false }, 0);
  // 气泡节拍 = duckIn(420) + 6200 = 6620，期间先让第1轮 recon 结束回到 hiding
  expect(peek.consumeHideBubble(2000)).toBe(false);
  // recon 结束后回到 hiding（reconAt=3820, reconUntil=3820+1100+1400=6320）
  peek.sample(6320);
  expect(peek.consumeHideBubble(6620)).toBe(true);
  expect(peek.consumeHideBubble(6700)).toBe(false);
});

it('贴边时用招手回应待处理请求，用失落探头提醒失败', () => {
  const peek = new EdgePeek(() => 0);
  peek.setState({ side: 'right', dragging: false }, 0);
  peek.setUrgent('attention', 600);
  expect(peek.sample(900)).toMatchObject({
    phase: 'urgent',
    clipKind: 'caught',
    expression: 'confused',
    exposure: 0.96,
  });
  peek.setUrgent('failed', 1000);
  expect(peek.sample(1300)).toMatchObject({
    phase: 'urgent',
    clipKind: 'peek',
    expression: 'sad',
    exposure: 0.96,
  });
  peek.setUrgent(false, 1400);
  expect(peek.sample(1700)).toMatchObject({ phase: 'hiding' });
});
