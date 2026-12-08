import type { IdleActionId } from '../types';

export type TimePeriod =
  | 'early-morning'
  | 'morning'
  | 'noon'
  | 'afternoon'
  | 'evening'
  | 'night'
  | 'late-night';

export interface IdleMurmur {
  text: string;
  durationMs: number;
}

export interface IdleMurmurOptions {
  autonomyActive: boolean;
  hasVisibleEphemeral: boolean;
  nowDate?: Date;
}

const RECENT_LIMIT = 18;
const LOCAL_COOLDOWN_MIN_MS = 10_000;
const LOCAL_COOLDOWN_MAX_MS = 18_000;
const AUTONOMY_COOLDOWN_MIN_MS = 24_000;
const AUTONOMY_COOLDOWN_MAX_MS = 36_000;

export const IDLE_ACTION_MURMURS: Readonly<Record<IdleActionId, readonly string[]>> = {
  'glance-around': [
    '偷偷瞄一眼桌面角落，有没有藏着什么好玩的~',
    '左边看看，右边看看，今天桌面风景不错嘛！',
    '刚才好像有什么闪了一下，是我眼花了吗？',
    '巡视领地中… 嗯，每个图标都乖乖待在原地！',
    '咦，那边的光标是不是刚才动了一下？',
    '四处张望一下，确认主人还在屏幕前面~',
    '桌面这么宽敞，等会儿要不要去那边逛一圈呢？',
    '左瞧瞧右瞅瞅，假装自己是很认真值班的侦探~',
  ],
  stretch: [
    '呼——伸个大大的懒腰，全身都舒展开啦！',
    '骨头咔哒响了一下，你也顺便活动活动肩膀吧~',
    '坐久了容易僵硬，跟我一起深呼吸伸个懒腰！',
    '嗯唔… 伸直手脚的感觉真舒服呀~',
    '拉拉筋骨充个电，待会儿继续元气值守！',
    '伸完懒腰感觉又长高了一点点，嘿嘿~',
    '哎呀好松快，顺便给眼睛也放两秒假吧~',
    '举起双手够一够屏幕顶边… 差一点点就摸到啦！',
  ],
  doze: [
    '呼噜… 趁现在安静，偷偷眯三秒钟…',
    '眼皮有点打架了，梦里好像有香喷喷的小点心…',
    '一颗星星、两颗星星… 才不是在打瞌睡呢…',
    'zZ… 放心，有消息我第一时间就会弹起来的！',
    '屏幕暖烘烘的，好适合蜷起来小憩一会儿呀…',
    '打个小哈欠，充电 5% 中，请勿拍打~',
    '刚才差点梦到自己在云朵上打滚了…',
    '闭眼养神三秒钟，嘘——别吵醒我的美梦~',
  ],
  'hum-sway': [
    '啦啦啦~ 哼一首只有桌面能听见的小调 ♪',
    '左摇摇、右晃晃，今天的节奏刚刚好~',
    '心情不错的时候，忍不住就想跟着节拍晃起来 ♪',
    '哒哒哒~ 自带背景音乐，工作效率加倍！',
    '摇摆摇摆，把无聊和疲惫全都甩掉~',
    '这首即兴小曲叫《摸鱼也是正经事》，好听吗 ♪',
    '悄悄打着拍子，陪你一起把时间变轻快~',
    '哼着歌晃两下，感觉空气都变甜啦~',
  ],
  'mini-hop': [
    '嘿咻！原地轻蹦一下，检查重力还正不正常~',
    '蹦哒蹦哒，保持轻盈才能随时起飞！',
    '哇，刚才这一下跳得比上次高了一毫米吧！',
    '活动一下小脚丫，免得站着站着睡着啦~',
    '噔噔！充满弹性，今天也是活力满满的一天！',
    '假装地板是蹦床，轻轻弹两下试试看~',
    '一二跳！能量槽瞬间回满的感觉真好！',
    '蹦起来看看能不能望到屏幕外面的世界~',
  ],
  pacing: [
    '左走两步，右走两步… 正在思考非常深奥的零食问题。',
    '踱来踱去，假装自己正在统筹一项超级大工程~',
    '嗯… 接下来是先发呆呢，还是先伸个懒腰呢？',
    '坐久了走一走，哪怕只是在桌面踱两步也很养生！',
    '一步、两步、转身！巡逻路线闭着眼都能走对~',
    '边走边想点子，说不定灵感就在脚边冒出来了！',
    '小小地走两步活动筋骨，不会挡到你吧？',
    '来回巡查完毕，目前桌面秩序十分良好~',
  ],
  'curious-peek': [
    '歪个头看看… 你现在是不是正在忙很厉害的事呀？',
    '咦？从这个角度看屏幕，好像有点不一样诶！',
    '悄悄探个头，我绝对不会打扰你专心做事的~',
    '唔… 认真观察中，感觉学到了不得了的东西！',
    '歪头杀准备就绪，有没有偷偷看我一眼呀？',
    '好奇心冒出来了，这里藏着什么小秘密呢？',
    '凑近一点瞧瞧… 嗯，虽然不太懂，但觉得你好厉害！',
    '歪着脑袋想了半天，还是决定先乖乖陪着你~',
  ],
  'happy-wiggle': [
    '开心到忍不住原地扭两下，耶~',
    '不知怎么的，待在你桌面边上就觉得好踏实呀！',
    '晃晃悠悠扭一扭，把好运气全都抖出来 ✨',
    '今天也在好好陪着你，给自己贴一朵小红花！',
    '突然心情超好！要不要顺手摸摸我的头呀？',
    '雀跃扭扭舞上线，给你输送一点点快乐能量~',
    '嘿嘿，感觉等会儿会有顺心的小好事发生！',
    '扭一扭放松一下，保持好心情最重要啦~',
  ],
  'spin-peek': [
    '转一圈！360 度全方位确认桌面安全无虞~',
    '嗖地转个身，微风吹过的感觉真棒！',
    '东南西北全部巡查完毕，没有漏掉任何角落！',
    '原地转个漂亮的圈，刚才有没有看到残影呀？',
    '雷达扫描启动——滴、滴、滴，发现可爱的主人一位！',
    '转圈圈展示一下轻盈身法，差点没稳住嘿嘿~',
    '换个方向透透气，顺便活动一下脖子~',
    '全方位巡逻完成，继续安心待在原地值守！',
  ],
  daydream: [
    '抬头放空中… 要是天上会掉软乎乎的小点心就好了。',
    '发呆也是一种很认真的蓄力方式哦~',
    '脑子里飘过一朵云、两朵云、还有一杯温热奶茶…',
    '安静待一会儿，听听桌面风吹过的声音（其实没有风）。',
    '在想一个大问题：窗口关掉以后都去哪儿休息了呢？',
    '放空思绪三秒钟，帮你的桌面留一点温柔空白~',
    '数着飘过去的小泡泡，感觉时间都慢下来了…',
    '就这样静静陪着你发会儿呆，好像也挺幸福的呢~',
  ],
  'sit-rest': [
    '坐下来晃晃小脚，桌面的微风吹过来好舒服呀~',
    '先歇一歇小腿，有新任务我马上弹起来！',
    '盘腿坐好陪你写代码，节奏稳稳的 ♪',
    '摇摇脚丫放空两秒，顺便把心情也理顺~',
    '席地而坐视野刚刚好，屏幕一举一动尽收眼底！',
    '左脚晃晃、右脚晃晃，自带慢速节拍器~',
    '久站也要记得坐下来放松一下哦，我也以身作则！',
    '乖乖坐好当你的桌面小挂件，随时喊我都听得见~',
  ],
  'sit-doze': [
    '坐着坐着眼皮开始打架啦… 唔，没睡没睡！',
    'zZ… 坐着打个小盹最舒服了，一有动静立马醒~',
    '头一点一点的… 刚刚差点在原地睡着了！',
    '趁现在风平浪静，坐着眯一小会儿充充电…',
    '呼噜… 梦里好像在啃软乎乎的小蛋糕… 啊，惊醒！',
    '坐姿省电模式已开启，放心绝不会漏掉提醒的~',
    '眼皮越来越沉… 坚持住，再眨两下眼就清醒了！',
    '轻轻点个头打个小盹，你忙你的不用管我呀…',
  ],
  nap: [
    '蜷成一小团充会儿电，五秒钟后满血复活~',
    '呼噜呼噜… 缩成暖呼呼的一小只偷偷休息中…',
    '小睡片刻恢复元气，醒来继续陪你冒险 ✨',
    '把自己团成一个圆滚滚的小球，安全感拉满！',
    '屏幕边暖烘烘的，蜷着眯一会儿太惬意啦…',
    '低功耗休眠 3% 中… 听到提示音就会瞬间弹起！',
    '悄悄抱膝小憩一会儿，顺便整理一下今天的好心情~',
    '晚安一小会儿，梦里也在默默帮你守着代码呢…',
  ],
  'deep-dance': [
    '打个响指，深海舞台亮灯啦！鲸尾负责打拍子 ♪',
    '一步踩浪，两步转身，围裙上的小鲸鱼也跟着跳！',
    '跟我挥挥手呀，今天桌面第一排给你留了座。',
    '左脚点起一朵浪花，右脚接住下一拍！',
    '这一段叫《编译成功的海底派对》，准备好应援了吗？',
    '刚才甩头那一下，连呆毛都踩准了鼓点！',
    '海底回声刚好三拍，最后一拍送你一个眨眼。',
    '把那条绿勾当荧光棒挥两下，鲸鱼偶像登场！',
  ],
  'deep-bubble-blow': [
    '遇到绕不出来的 Bug，就先吹个泡泡吧。',
    '呼——这串泡泡装着三个猜想，先戳最亮的那个！',
    '咕噜咕噜，小泡泡飞过刘海啦，抬头也追不上它。',
    '先把卡住的思路吹圆一点，一起看它浮上来。',
    '第二个泡泡偷偷分叉了，海底也有 Git 分支呀。',
    '嘘，这颗泡泡里存着灵感，得用指尖轻轻拆开。',
    '啪！这颗泡泡没了，刚才那一点亮光送给你。',
    '吹出来一串透明小句号，今天这段就先写到这里。',
  ],
  'deep-think-eureka': [
    '让我把思路从头捋一遍……叮，原来卡在这一步！',
    '刚才那段推理绕过两片珊瑚，终于游回答案了。',
    '把两个线索叠在一起……哈，鲸尾都跟着亮了一下！',
    '我先蹲下来想想，再举手给你看刚捞到的解法。',
    '这道题藏得真深，幸好我认识海沟里的捷径。',
    '等一下，少看了一层括号……这下连上啦！',
    '围裙口袋里那张便签刚好能补上缺的这一环。',
    '我刚眯着眼数到第三步，答案自己冒了个泡。',
  ],
  'deep-maid-curtsy': [
    '深海值班女仆向你行礼，今天也请多关照呀。',
    '请稍等，我要把裙摆和尾巴先摆到同一边。',
    '小围裙掸干净啦，接下来给你鞠个鲸式小躬。',
    '这一礼献给按时喝水的人，你有偷偷合格吗？',
    '提裙、后撤、低头，啊呀差点忘了加一个眨眼。',
    '蕾丝发带刚理好，行礼的时候可得端端正正。',
    '白围裙上的小鲸鱼也低了下头，你看见了吗？',
    '海底下午茶已经摆好，给你留了靠窗的座位。',
  ],
  'deep-tail-boogie': [
    '看我的双叶鲸尾，一左一右就能拨开整片洋流！',
    '双手变小鲸鳍，绕着桌角划两下就能掉头。',
    '今天的洋流打了三个弯，我的呆毛跟上了两个。',
    '尾巴一摆，搁浅的灵感就被潮水推回来了。',
    '大鲸尾给你扇扇风，海底出品的一点点凉快。',
    '我划右鳍的时候你数拍子，数到四就换左手。',
    '嘿嘿，波浪发和鲸尾正在比谁能摇得更齐。',
    '这一尾摆得正好，把桌角堆着的困意拍散啦。',
  ],
};

export const TIME_PERIOD_MURMURS: Readonly<Record<TimePeriod, readonly string[]>> = {
  'early-morning': [
    '早安呀！新的一天从舒舒服服伸个懒腰开始~',
    '清晨空气好清新，喝口温水再慢慢进入状态吧~',
    '这么早就醒啦，我也会精神抖擞地陪着你的！',
  ],
  morning: [
    '上午精力最足啦，一起稳稳推进今天的小目标吧~',
    '早上的阳光照在桌面上，感觉整个人都亮晶晶的~',
    '忙起来也别忘了时不时眨眨眼、喝口水哦~',
  ],
  noon: [
    '快到午饭时间啦，今天想吃点什么好吃的呀？',
    '中午记得好好吃饭休息，下午才更有干劲呢~',
    '午间微微有点困意，吃完饭小眯一会儿也不错呀~',
  ],
  afternoon: [
    '下午茶时间到！要不起来接杯水、活动一下腰背？',
    '午后容易犯困，我来蹦两下帮你提提神吧~',
    '不知不觉已经下午啦，进度条肯定悄悄涨了不少！',
  ],
  evening: [
    '傍晚的霞光一定很温柔，今天也辛苦你啦~',
    '天色慢慢暗下来了，记得按时吃晚饭哦~',
    '收尾阶段稳扎稳打，我在旁边给你悄悄加油~',
  ],
  night: [
    '夜晚的桌面安静又安心，有我一直亮着小灯陪你~',
    '忙了一天啦，注意别太累着眼睛，记得眺望一下远处哦~',
    '晚上适合慢下来，把收尾的小事一件件轻轻划掉~',
  ],
  'late-night': [
    '夜深啦… 熬夜的话记得多喝水，早点去和被窝团聚呀~',
    '这么晚还在忙，我揉揉眼睛继续乖乖守着你…',
    '深夜限定陪伴模式开启，忙完这一段就快去休息吧~',
  ],
};

export const PET_PERSONA_MURMURS: Readonly<Record<string, readonly string[]>> = {
  'chatgpt-dragon-3d': [
    '理一理发饰，扇两下龙翼，小龙娘今天也来陪你写代码啦~',
    '尾巴晃了两下，好像想到新点子了！等你忙完一起试试？',
    'ChatGPT娘在桌角值守中，你忙你的，我帮你看着消息 ✨',
    '把金边裙摆理平，再把翅膀收好，坐下来陪你慢慢想~',
    '悄悄用龙尾敲两下节拍，给正在解难题的你加油 ♪',
  ],
  'nero-padoru-3d': [
    'Padoru Padoru~ 唔姆！圣诞尼禄提着满满一袋好消息来陪你写代码啦 ♪',
    '晃晃圣诞帽上的大毛球，今天的 Bug 统统在余的歌声里退散吧 ✨',
    '大白礼物袋已经装好今天的灵感，等你敲完这一段就拆开看看？',
    '唔姆，余可是在桌角认真值守的哦，有新消息立刻第一时间奏报！',
    '整理好红白斗篷和蝴蝶结，不管几月都要元气满满地 Padoru 呀~',
  ],
  'dark-angel-3d': [
    '为了雄狮！暗黑天使已在你的桌角就位，任何异常都会第一时间禀报。',
    '头盔目镜扫描完毕——今日代码防线稳固，继续推进吧，兄弟。',
    '轻拂肩甲上的纯洁印记，愿编译一次通过、测试全绿无瑕。',
    '动力背包平稳低鸣，若遇顽固异端 Bug，随时唤我共赴战线。',
    '披风与战袍已整饬完毕，我自于暗影中静候你的下一道指令。',
  ],
  'deep-3d': [
    '咕噜，deepseek 把小围裙系好啦。今天也在桌边陪你值班~',
    '遇到绕不出来的 Bug，就先吹个泡泡吧。我陪你从头捋一遍。',
    '小鲸尾刚刚摆了两下，好像把卡住的思路甩松了一点！',
    '给你留了一杯温水。等这段跑完，记得抿一口呀。',
    '我把散落的灵感都收进围裙口袋了，你想用的时候来拿哦。',
  ],
  'mio-3d': [
    '猫耳微微动了一下——Mio 在桌角安静守着你呢，有新消息会马上提醒。',
    '把红色发卡和袖口理整齐啦，这一段代码也一起稳稳走完吧。',
    '如果思路卡住了，就先深呼吸两下，我就在旁边陪你慢慢理顺。',
    '每一刻都很珍贵，所以写完这一段记得抬头歇一会儿眼睛哦。',
    '轻踩着短靴在屏幕边巡逻了一圈，今天也是风平浪静的好状态~',
  ],
  'yueying-cape-dancer': [
    '抖抖小披风，今天也在你的桌面稳稳守望~',
    '披风一扬，星光和好运都会乖乖聚过来哦 ✨',
    '夏乌拉正在安静巡夜中，有事随时点我一下呀~',
    '轻踮脚尖转个圈，披风的弧度是不是超好看？',
    '守在屏幕一角看着你忙前忙后，我也觉得很安心呢~',
  ],
};

export function timePeriodForHour(hour: number): TimePeriod {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 5 && h < 8) return 'early-morning';
  if (h >= 8 && h < 11) return 'morning';
  if (h >= 11 && h < 14) return 'noon';
  if (h >= 14 && h < 17) return 'afternoon';
  if (h >= 17 && h < 20) return 'evening';
  if (h >= 20 && h < 23) return 'night';
  return 'late-night';
}

export function murmurDurationMs(text: string): number {
  const chars = Array.from(text).length;
  const extra = Math.max(0, chars - 14) * 85;
  return Math.max(3400, Math.min(6500, 3400 + extra));
}

export class IdleMurmurController {
  private readonly recent: string[] = [];
  private nextSpeakAtMs?: number;

  constructor(private readonly random: () => number = Math.random) {}

  noteExternalSpeech(nowMs: number, autonomyActive: boolean): void {
    this.nextSpeakAtMs = nowMs + this.cooldownMs(autonomyActive);
  }

  reset(): void {
    this.nextSpeakAtMs = undefined;
    this.recent.length = 0;
  }

  trySpeak(
    actionId: IdleActionId,
    petId: string,
    nowMs: number,
    options: IdleMurmurOptions,
  ): IdleMurmur | undefined {
    if (options.hasVisibleEphemeral) return undefined;
    if (this.nextSpeakAtMs === undefined) {
      if (options.autonomyActive) {
        // DeepSeek 自由活动已开启时先留出窗口让大模型开口，久未发言时再由本地温和补位。
        this.nextSpeakAtMs = nowMs + this.cooldownMs(true);
        return undefined;
      }
    } else if (nowMs < this.nextSpeakAtMs) {
      return undefined;
    }

    const text = this.pickLine(actionId, petId, options.nowDate ?? new Date());
    this.nextSpeakAtMs = nowMs + this.cooldownMs(options.autonomyActive);
    return { text, durationMs: murmurDurationMs(text) };
  }

  pickLine(actionId: IdleActionId, petId: string, nowDate: Date = new Date()): string {
    const actionPool = IDLE_ACTION_MURMURS[actionId];
    const personaPool = PET_PERSONA_MURMURS[petId];
    const timePool = TIME_PERIOD_MURMURS[timePeriodForHour(nowDate.getHours())];

    const roll = this.random();
    let chosenPool: readonly string[] = actionPool;
    if (personaPool && personaPool.length > 0 && roll < 0.18) {
      chosenPool = personaPool;
    } else if (roll >= 0.18 && roll < 0.34) {
      chosenPool = timePool;
    }

    const freshInChosen = chosenPool.filter((line) => !this.recent.includes(line));
    const pool =
      freshInChosen.length > 0
        ? freshInChosen
        : actionPool.filter((line) => !this.recent.includes(line));
    const finalPool = pool.length > 0 ? pool : actionPool;
    const index = Math.min(finalPool.length - 1, Math.floor(Math.max(0, this.random()) * finalPool.length));
    const selected = finalPool[index];
    this.recent.push(selected);
    if (this.recent.length > RECENT_LIMIT) this.recent.shift();
    return selected;
  }

  private cooldownMs(autonomyActive: boolean): number {
    const min = autonomyActive ? AUTONOMY_COOLDOWN_MIN_MS : LOCAL_COOLDOWN_MIN_MS;
    const max = autonomyActive ? AUTONOMY_COOLDOWN_MAX_MS : LOCAL_COOLDOWN_MAX_MS;
    const draw = Math.max(0, Math.min(1, this.random()));
    return Math.round(min + (max - min) * draw);
  }
}
