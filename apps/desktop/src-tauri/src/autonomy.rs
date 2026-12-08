//! DeepSeek API 驱动的桌宠桌面自由活动模块。
//!
//! 本模块严格限定仅用于桌宠的自主活动决策（移动、原地动作和短句自言自语），
//! 不接触也不向外部发送任何会话内容、代码、项目名或系统通知详情。

use crate::{
    NotificationRuntime, notification_paths,
    placement::{DesktopContext, WindowPlacement},
    platform,
    settings::{
        ActivityRange, DEEPSEEK_DEFAULT_MODEL, DEFAULT_PET_NAME, MAX_ACTIVITY_SPEED,
        MIN_ACTIVITY_SPEED, Preferences, builtin_pet_name, valid_deepseek_model,
    },
};
use pet_core::{AppPaths, paths::wall_clock_ms};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    sync::{
        Mutex, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tokio::sync::watch;

pub const DEEPSEEK_CHAT_COMPLETIONS_URL: &str = "https://api.deepseek.com/chat/completions";
pub(crate) const DEEPSEEK_PET_ID: &str = "deep-3d";
pub(crate) const MIO_PET_ID: &str = "mio-3d";

const MIN_PAUSE_MS: u64 = 10_000;
const MAX_PAUSE_MS: u64 = 35_000;
const DEFAULT_PAUSE_MS: u64 = 16_000;
const USER_INTERACTION_COOLDOWN_MS: u64 = 7_000;
const MOVE_STEP_MS: u64 = 33;
pub const WALK_SPEED_PX_PER_SEC: f64 = 175.0;
const MIN_WALK_DURATION_MS: u64 = 900;
const MAX_WALK_DURATION_MS: u64 = 4_200;
const BASE_HOP_DURATION_MS: f64 = 760.0;
const MIN_HOP_DURATION_MS: f64 = 450.0;
const MAX_HOP_DURATION_MS: f64 = 1_200.0;
const MAX_THOUGHT_CHARS: usize = 64;
const MAX_THOUGHTS_PER_PLAN: usize = 3;
const MAX_HISTORY_ITEMS: usize = 6;
const MAX_RECENT_THOUGHTS: usize = 10;
const MIN_PAUSE_THOUGHT_GAP_MS: u64 = 6_000;
const MIN_PAUSE_TAIL_MS: u64 = 3_000;
const INITIAL_RETRY_BACKOFF: Duration = Duration::from_secs(15);
const MAX_RETRY_BACKOFF: Duration = Duration::from_secs(300);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeepSeekActivityStatus {
    pub configured: bool,
    pub enabled: bool,
    pub running: bool,
    pub model: String,
    pub last_action: Option<String>,
    pub last_thought: Option<String>,
    pub last_updated_at_ms: Option<u64>,
    pub last_error: Option<String>,
}

impl Default for DeepSeekActivityStatus {
    fn default() -> Self {
        Self {
            configured: false,
            enabled: true,
            running: false,
            model: DEEPSEEK_DEFAULT_MODEL.into(),
            last_action: None,
            last_thought: None,
            last_updated_at_ms: None,
            last_error: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeepSeekTestResult {
    pub ok: bool,
    pub model: String,
    pub latency_ms: u64,
    pub reply: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActivityAction {
    Walk,
    Patrol,
    Hop,
    Wave,
    Rest,
    LookAround,
    Stretch,
    Doze,
    Hum,
    Spin,
    SitRest,
    SitDoze,
    Nap,
    DeepDance,
    DeepBubbleBlow,
    DeepThinkEureka,
    DeepMaidCurtsy,
    DeepTailBoogie,
    MioZephyrDance,
    MioFluteSerenade,
    MioRingFlourish,
    MioEarTwitch,
    MioDiaryJot,
}

pub(crate) struct PetIdleAction {
    action: ActivityAction,
    api_name: &'static str,
    pub(crate) id: &'static str,
    pub(crate) label: &'static str,
    pub(crate) duration_ms: u64,
    pub(crate) thoughts: [&'static str; 3],
}

// 菜单与自由活动共用动作时长和开场台词，避免同一个动作在不同入口被截断。
pub(crate) const DEEP_IDLE_ACTIONS: &[PetIdleAction] = &[
    PetIdleAction {
        action: ActivityAction::DeepDance,
        api_name: "deep_dance",
        id: "deep-dance",
        label: "深海摇摆舞",
        duration_ms: 4_800,
        thoughts: [
            "一、二、三、四！跟着深海的拍子一起摇摆吧！",
            "海底偶像登台啦，最后一下请看我的眨眼！",
            "脚尖一点，裙摆转个弯，鲸尾刚好赶上副歌！",
        ],
    },
    PetIdleAction {
        action: ActivityAction::DeepBubbleBlow,
        api_name: "deep_bubble_blow",
        id: "deep-bubble-blow",
        label: "吹深海泡泡",
        duration_ms: 4_200,
        thoughts: [
            "遇到绕不出来的 Bug，就先吹个泡泡吧！",
            "嘘，小泡泡正在上浮，戳一下会蹦出星光哦！",
            "给这个泡泡装上一点灵感，看它先飘到哪里！",
        ],
    },
    PetIdleAction {
        action: ActivityAction::DeepThinkEureka,
        api_name: "deep_think_eureka",
        id: "deep-think-eureka",
        label: "深度思考顿悟",
        duration_ms: 4_600,
        thoughts: [
            "让我托着下巴想想，唔……有了，就是这一步！",
            "沿着这条思路再游一圈，答案已经露出鱼鳍了！",
            "叮！原来只要把刚才那两步换个顺序就通了！",
        ],
    },
    PetIdleAction {
        action: ActivityAction::DeepMaidCurtsy,
        api_name: "deep_maid_curtsy",
        id: "deep-maid-curtsy",
        label: "鲸尾女仆礼",
        duration_ms: 3_800,
        thoughts: [
            "裙角提好，鲸尾轻轻扬起，深海女仆向你问好！",
            "先退半步，再行个礼，围裙上的小鲸鱼也来问好！",
            "礼行完啦，刚刚那个眨眼是今天的特别款！",
        ],
    },
    PetIdleAction {
        action: ActivityAction::DeepTailBoogie,
        api_name: "deep_tail_boogie",
        id: "deep-tail-boogie",
        label: "鲸尾律动摇",
        duration_ms: 4_000,
        thoughts: [
            "借我一股暖洋流，大鲸尾马上给你划个浪花！",
            "左边一下，右边一下，小鱼鳍也来给鲸尾伴舞！",
            "看见尾巴尖了吗？它还偷偷多摇了半拍哦！",
        ],
    },
];

pub(crate) const MIO_IDLE_ACTIONS: &[PetIdleAction] = &[
    PetIdleAction {
        action: ActivityAction::MioZephyrDance,
        api_name: "mio_zephyr_dance",
        id: "mio-zephyr-dance",
        label: "疾风跃动舞",
        duration_ms: 4_800,
        thoughts: [
            "脚尖跟上了吗？来，陪我踩完这四拍。",
            "这一下跳高点，红发卡可得夹牢啦。",
            "刚才那半拍留给你。一起落地吧！",
        ],
    },
    PetIdleAction {
        action: ActivityAction::MioFluteSerenade,
        api_name: "mio_flute_serenade",
        id: "mio-flute-serenade",
        label: "送行之笛",
        duration_ms: 5_000,
        thoughts: [
            "我吹一小段。等尾音落下，一起看光点升起来。",
            "今天卡住的 Bug，就趁这阵笛声送走吧。",
            "最后几个音很轻，凑近一点也行。",
        ],
    },
    PetIdleAction {
        action: ActivityAction::MioRingFlourish,
        api_name: "mio_ring_flourish",
        id: "mio-ring-flourish",
        label: "双环演武",
        duration_ms: 4_400,
        thoughts: [
            "先压低重心，再从侧面闪过去。跟得上吗？",
            "双环在桌边划了个弧，刚好连杯沿也没碰到。",
            "双脚踩稳，手腕一收。嗯，这回干净利落。",
        ],
    },
    PetIdleAction {
        action: ActivityAction::MioEarTwitch,
        api_name: "mio_ear_twitch",
        id: "mio-ear-twitch",
        label: "猫耳雷达",
        duration_ms: 4_000,
        thoughts: [
            "嘘，耳朵听见桌子右边响了一下。",
            "原来是回车键。我听见了两声，还以为是谁靠近。",
            "虚惊一场。刚才耳朵抖那么快？咳，你看错啦。",
        ],
    },
    PetIdleAction {
        action: ActivityAction::MioDiaryJot,
        api_name: "mio_diary_jot",
        id: "mio-diary-jot",
        label: "写进日记",
        duration_ms: 4_600,
        thoughts: [
            "等我写两笔。今天和你并肩的这会儿，值得记住。",
            "这一页快满了，挤一行给刚刚通过的测试吧。",
            "合上日记以前再看一眼。嗯，明天接着走。",
        ],
    },
];

pub(crate) fn exclusive_idle_actions(pet_id: &str) -> &'static [PetIdleAction] {
    match pet_id {
        DEEPSEEK_PET_ID => DEEP_IDLE_ACTIONS,
        MIO_PET_ID => MIO_IDLE_ACTIONS,
        _ => &[],
    }
}

fn all_exclusive_idle_actions() -> impl Iterator<Item = &'static PetIdleAction> {
    DEEP_IDLE_ACTIONS.iter().chain(MIO_IDLE_ACTIONS)
}

pub(crate) fn find_exclusive_idle_action(id: &str) -> Option<&'static PetIdleAction> {
    all_exclusive_idle_actions().find(|preset| preset.id == id)
}

impl ActivityAction {
    fn exclusive_preset(self) -> Option<&'static PetIdleAction> {
        all_exclusive_idle_actions().find(|preset| preset.action == self)
    }

    pub fn label_zh(self) -> &'static str {
        match self {
            Self::Walk => "桌面漫步",
            Self::Patrol => "桌面巡逻",
            Self::Hop => "开心蹦跳",
            Self::Wave => "招手致意",
            Self::Rest => "安静小憩",
            Self::LookAround => "东张西望",
            Self::Stretch => "伸个懒腰",
            Self::Doze => "打个小盹",
            Self::Hum => "哼歌摇摆",
            Self::Spin => "转圈巡视",
            Self::SitRest => "坐下晃脚",
            Self::SitDoze => "坐着打盹",
            Self::Nap => "蜷缩打盹",
            _ => self.exclusive_preset().expect("专属动作应有预设").label,
        }
    }

    pub fn api_name(self) -> &'static str {
        match self {
            Self::Walk => "walk",
            Self::Patrol => "patrol",
            Self::Hop => "hop",
            Self::Wave => "wave",
            Self::Rest => "rest",
            Self::LookAround => "look_around",
            Self::Stretch => "stretch",
            Self::Doze => "doze",
            Self::Hum => "hum",
            Self::Spin => "spin",
            Self::SitRest => "sit_rest",
            Self::SitDoze => "sit_doze",
            Self::Nap => "nap",
            _ => self.exclusive_preset().expect("专属动作应有预设").api_name,
        }
    }

    fn idle_action(self) -> Option<&'static str> {
        match self {
            Self::Rest => Some("daydream"),
            Self::LookAround => Some("glance-around"),
            Self::Stretch => Some("stretch"),
            Self::Doze => Some("doze"),
            Self::Hum => Some("hum-sway"),
            Self::Spin => Some("spin-peek"),
            Self::SitRest => Some("sit-rest"),
            Self::SitDoze => Some("sit-doze"),
            Self::Nap => Some("nap"),
            Self::Walk | Self::Patrol | Self::Hop | Self::Wave => None,
            _ => self.exclusive_preset().map(|preset| preset.id),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PetActivityPlan {
    pub action: ActivityAction,
    pub target_x: f64,
    pub target_y: f64,
    pub duration_ms: u64,
    pub pause_ms: u64,
    pub expression: Option<String>,
    pub effect: Option<String>,
    pub thought: Option<String>,
    pub follow_up_thoughts: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEffectPayload {
    pub x: f64,
    pub y: f64,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounce: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u8>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetActivityEvent {
    pub id: String,
    pub phase: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idle_action: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idle_action_duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expression: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expression_duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effect: Option<ActivityEffectPayload>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thought: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thought_duration_ms: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct ActivityPromptInput {
    pub pet_id: String,
    pub pet_name: String,
    pub work_area_width: u32,
    pub work_area_height: u32,
    pub current_norm_x: f64,
    pub current_norm_y: f64,
    pub activity_range: ActivityRange,
    pub active_minutes: u64,
    pub recent_actions: Vec<String>,
    pub recent_thoughts: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct DeepSeekError {
    pub message: String,
    pub fatal_auth: bool,
}

impl std::fmt::Display for DeepSeekError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

#[derive(Serialize)]
struct ChatCompletionRequest<'a> {
    model: &'a str,
    messages: [ChatMessage<'a>; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<ResponseFormat<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    temperature: Option<f32>,
    max_tokens: u32,
    stream: bool,
}

#[derive(Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Serialize)]
struct ResponseFormat<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
}

#[derive(Deserialize)]
struct ChatCompletionResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Deserialize)]
struct ChatChoice {
    message: ChatChoiceMessage,
}

#[derive(Deserialize)]
struct ChatChoiceMessage {
    #[serde(default)]
    content: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPlan {
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    target_x: Option<f64>,
    #[serde(default)]
    target_y: Option<f64>,
    #[serde(default)]
    duration_ms: Option<u64>,
    #[serde(default)]
    pause_ms: Option<u64>,
    #[serde(default)]
    expression: Option<String>,
    #[serde(default)]
    effect: Option<String>,
    #[serde(default)]
    thought: Option<String>,
    #[serde(default)]
    thoughts: Option<Vec<String>>,
}

pub struct DeepSeekClient {
    http: reqwest::Client,
    endpoint: String,
}

impl DeepSeekClient {
    pub fn new() -> Result<Self, DeepSeekError> {
        Self::with_endpoint(DEEPSEEK_CHAT_COMPLETIONS_URL)
    }

    pub fn with_endpoint(endpoint: impl Into<String>) -> Result<Self, DeepSeekError> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| DeepSeekError {
                message: format!("无法初始化网络客户端：{e}"),
                fatal_auth: false,
            })?;
        Ok(Self {
            http,
            endpoint: endpoint.into(),
        })
    }

    pub async fn plan_activity(
        &self,
        api_key: &str,
        model: &str,
        input: &ActivityPromptInput,
    ) -> Result<PetActivityPlan, DeepSeekError> {
        let system_prompt = build_system_prompt();
        let user_prompt = build_user_prompt(input);
        let content = self
            .complete(api_key, model, system_prompt, &user_prompt, true)
            .await?;
        parse_activity_plan_for_pet(
            &content,
            input.current_norm_x,
            input.current_norm_y,
            &input.pet_id,
        )
    }

    pub async fn test_connection(
        &self,
        api_key: &str,
        model: &str,
    ) -> Result<DeepSeekTestResult, DeepSeekError> {
        let trimmed_key = api_key.trim();
        if trimmed_key.is_empty() {
            return Err(DeepSeekError {
                message: "请先填写 DeepSeek API Key".into(),
                fatal_auth: true,
            });
        }
        let trimmed_model = model.trim();
        if !valid_deepseek_model(trimmed_model) {
            return Err(DeepSeekError {
                message: format!("不支持的 DeepSeek 模型：{trimmed_model}"),
                fatal_auth: true,
            });
        }
        let started = Instant::now();
        let content = self
            .complete(
                trimmed_key,
                trimmed_model,
                "你是一只可爱、简短回应的桌面宠物。只回复一句不超过16字的中文打招呼。",
                "测试连接，请向主人打个招呼。",
                false,
            )
            .await?;
        let latency_ms = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
        let reply =
            sanitize_thought(&content).unwrap_or_else(|| "连接成功，随时可以自由活动！".into());
        Ok(DeepSeekTestResult {
            ok: true,
            model: trimmed_model.into(),
            latency_ms,
            reply,
        })
    }

    async fn complete(
        &self,
        api_key: &str,
        model: &str,
        system_prompt: &str,
        user_prompt: &str,
        expect_json: bool,
    ) -> Result<String, DeepSeekError> {
        let is_reasoner = model == "deepseek-reasoner";
        let timeout = if is_reasoner {
            Duration::from_secs(60)
        } else {
            Duration::from_secs(25)
        };
        let request = ChatCompletionRequest {
            model,
            messages: [
                ChatMessage {
                    role: "system",
                    content: system_prompt,
                },
                ChatMessage {
                    role: "user",
                    content: user_prompt,
                },
            ],
            response_format: if expect_json && !is_reasoner {
                Some(ResponseFormat {
                    kind: "json_object",
                })
            } else {
                None
            },
            temperature: if is_reasoner { None } else { Some(1.0) },
            max_tokens: if is_reasoner {
                1024
            } else if expect_json {
                360
            } else {
                64
            },
            stream: false,
        };

        let response = self
            .http
            .post(&self.endpoint)
            .bearer_auth(api_key)
            .timeout(timeout)
            .json(&request)
            .send()
            .await
            .map_err(|error| {
                if error.is_timeout() {
                    DeepSeekError {
                        message: "请求 DeepSeek API 超时，请检查网络连接".into(),
                        fatal_auth: false,
                    }
                } else {
                    DeepSeekError {
                        message: "连接 DeepSeek API 失败，请检查网络或代理设置".into(),
                        fatal_auth: false,
                    }
                }
            })?;

        let status = response.status();
        if !status.is_success() {
            let code = status.as_u16();
            return Err(match code {
                401 => DeepSeekError {
                    message: "DeepSeek API Key 无效或已过期（HTTP 401）".into(),
                    fatal_auth: true,
                },
                402 => DeepSeekError {
                    message: "DeepSeek 账户余额不足（HTTP 402）".into(),
                    fatal_auth: true,
                },
                429 => DeepSeekError {
                    message: "DeepSeek API 请求过于频繁（HTTP 429），稍后重试".into(),
                    fatal_auth: false,
                },
                400 | 404 | 422 => DeepSeekError {
                    message: format!("DeepSeek API 请求参数或模型不受支持（HTTP {code}）"),
                    fatal_auth: false,
                },
                _ => DeepSeekError {
                    message: format!("DeepSeek 服务暂时异常（HTTP {code}），稍后重试"),
                    fatal_auth: false,
                },
            });
        }

        let payload: ChatCompletionResponse = response.json().await.map_err(|_| DeepSeekError {
            message: "DeepSeek API 响应格式无效".into(),
            fatal_auth: false,
        })?;
        let text = payload
            .choices
            .into_iter()
            .next()
            .and_then(|choice| choice.message.content)
            .unwrap_or_default();
        if text.trim().is_empty() {
            return Err(DeepSeekError {
                message: "DeepSeek API 返回了空内容".into(),
                fatal_auth: false,
            });
        }
        Ok(text)
    }
}

pub fn build_system_prompt() -> &'static str {
    "你是桌面宠物的自主行为控制器，仅负责决定桌宠在电脑桌面上的自由活动和活泼可爱的中文碎碎念。\n\
请严格只输出一个 JSON 对象，不要包含额外解释，字段如下：\n\
- action: 字符串，可选 \"walk\" | \"patrol\" | \"hop\" | \"wave\" | \"rest\" | \"look_around\" | \"stretch\" | \"doze\" | \"hum\" | \"spin\" | \"sit_rest\" | \"sit_doze\" | \"nap\"，以及用户消息中列出的当前宠物专属动作。优先在允许活动范围内自由走动，并穿插招手、坐下晃脚、坐着打盹、蜷缩打盹、发呆、张望、伸懒腰、哼歌或转圈等原地动作。\n\
- targetX: 0.00 到 1.00 之间的小数，表示目标横向位置比例（0 在桌面最左，1 在最右），请保持在用户给出的允许活动范围 x 区间内。\n\
- targetY: 0.00 到 1.00 之间的小数，表示目标纵向位置比例（0 在桌面最上，1 在最下），请保持在用户给出的允许活动范围 y 区间内。\n\
- durationMs: 动作持续毫秒数（1500 到 5000）。\n\
- pauseMs: 本次活动结束后休息毫秒数（12000 到 30000）。\n\
- effect: \"sparkle\" | \"heart\" | \"note\" | \"star\" | \"zzz\" | \"question\" | \"bubble\" | \"none\" 之一。原地动作已自带粒子，可选 none。\n\
- expression: 可选字符串，必须是 \"happy\" | \"excited\" | \"confused\" | \"angry\" | \"sad\" | \"shy\" | \"sleepy\" | \"surprised\" | \"dizzy\" | \"none\" 之一，按心情搭配面部表情。\n\
- thought: 动作开始时的中文碎碎念（10 到 32 字，语气自然俏皮、有画面感，尽量每次都说一句，不要留空）。\n\
- thoughts: 字符串数组，提供 1 到 2 句紧接着的补充碎碎念（每句 10 到 32 字），用于在走路到达、动作后或休息间隙继续小声嘀咕；题材可轮换桌面角落见闻、幻想小零食、伸懒腰/打盹感叹、哼歌小脑洞、关心主人喝水眨眼放松等，避免和最近碎碎念重复。"
}

pub fn build_user_prompt(input: &ActivityPromptInput) -> String {
    let history = if input.recent_actions.is_empty() {
        "暂无（刚醒来，适合先在桌面上自由逛一逛）".to_owned()
    } else {
        input.recent_actions.join(" -> ")
    };
    let thoughts_line = if input.recent_thoughts.is_empty() {
        String::new()
    } else {
        format!(
            "\n最近碎碎念（请换个新话题，不要重复）：{}",
            input.recent_thoughts.join(" / ")
        )
    };
    let range = input.activity_range.normalized();
    let mut prompt = format!(
        "宠物名称：{}\n桌面活动区域：{}x{}（逻辑像素）\n允许活动范围：{}（x={:.2}..{:.2}, y={:.2}..{:.2}）\n当前位置比例：x={:.2}, y={:.2}\n已自由活动时长：{} 分钟\n最近活动记录：{}{}\n请规划下一次桌宠自由活动，targetX 与 targetY 需落在允许活动范围内，并写 2 到 3 句生动自然的中文碎碎念（thought + thoughts），避免反复停留在相同位置或重复同一句话。",
        input.pet_name,
        input.work_area_width,
        input.work_area_height,
        range.preset.label_zh(),
        range.min_x.clamp(0.0, 1.0),
        range.max_x.clamp(0.0, 1.0),
        range.min_y.clamp(0.0, 1.0),
        range.max_y.clamp(0.0, 1.0),
        input.current_norm_x.clamp(0.0, 1.0),
        input.current_norm_y.clamp(0.0, 1.0),
        input.active_minutes,
        history,
        thoughts_line
    );
    let persona = match input.pet_id.as_str() {
        DEEPSEEK_PET_ID => Some("当前宠物是蓝发鲸尾女仆"),
        MIO_PET_ID => Some(concat!(
            "当前宠物是《异度神剑3》的弥央（Mio）：银白短发别着两枚红发卡，古拉族猫耳听见异响就会抖，被夸会害羞嘴硬。",
            "她是安格努斯的送行者，也是一位敏捷的疾风士，吹长笛送走光点，挥双环轻盈闪避。",
            "她深知时间有限，会写日记留住值得珍惜的当下。她温柔坚定，能飒爽地并肩赶路，也会小声提醒你喝水、眨眼、早点睡。",
            "用她的第一人称说短句，把笛声、日记、猫耳、红发卡和双环自然放进桌面日常，例如把卡住的 Bug 化成光点送走"
        )),
        _ => None,
    };
    if let Some(persona) = persona {
        let actions = exclusive_idle_actions(&input.pet_id)
            .iter()
            .map(|preset| format!("{}（{}）", preset.api_name, preset.label))
            .collect::<Vec<_>>()
            .join("、");
        prompt.push_str(&format!(
            "\n{persona}，可以穿插专属原地动作：{actions}。这些动作有固定时长、自带表情和粒子，请省略 durationMs、expression、effect，并写贴合动作与角色的中文碎碎念。"
        ));
    }
    prompt
}

fn strip_think_blocks(raw: &str) -> String {
    let mut output = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find("<think>") {
        output.push_str(&rest[..start]);
        if let Some(end) = rest[start..].find("</think>") {
            rest = &rest[start + end + "</think>".len()..];
        } else {
            return output;
        }
    }
    output.push_str(rest);
    output
}

fn extract_json_object(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    let start = trimmed.find('{')?;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (offset, ch) in trimmed[start..].char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(&trimmed[start..=start + offset]);
                }
            }
            _ => {}
        }
    }
    None
}

fn sanitize_thought(raw: &str) -> Option<String> {
    let cleaned = strip_think_blocks(raw);
    let compact: String = cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches(|c| matches!(c, '"' | '\'' | '「' | '」' | '`'))
        .trim()
        .to_owned();
    if compact.is_empty() {
        return None;
    }
    let mut truncated: String = compact.chars().take(MAX_THOUGHT_CHARS).collect();
    if compact.chars().count() > MAX_THOUGHT_CHARS {
        truncated.push('…');
    }
    Some(truncated)
}

fn normalize_effect(raw: Option<String>) -> Option<String> {
    match raw
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some(kind @ ("heart" | "sparkle" | "note" | "star" | "zzz" | "question" | "bubble")) => {
            Some(kind.into())
        }
        _ => None,
    }
}

fn normalize_expression(raw: Option<String>) -> Option<String> {
    match raw
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some(
            expr @ ("happy" | "excited" | "confused" | "angry" | "sad" | "shy" | "sleepy"
            | "surprised" | "dizzy"),
        ) => Some(expr.into()),
        _ => None,
    }
}

pub fn parse_activity_plan(
    raw_content: &str,
    fallback_x: f64,
    fallback_y: f64,
) -> Result<PetActivityPlan, DeepSeekError> {
    parse_activity_plan_for_pet(raw_content, fallback_x, fallback_y, "")
}

fn parse_activity_plan_for_pet(
    raw_content: &str,
    fallback_x: f64,
    fallback_y: f64,
    pet_id: &str,
) -> Result<PetActivityPlan, DeepSeekError> {
    let stripped = strip_think_blocks(raw_content);
    let json_slice = extract_json_object(&stripped).ok_or_else(|| DeepSeekError {
        message: "DeepSeek 返回的活动指令格式无法解析".into(),
        fatal_auth: false,
    })?;
    let parsed: RawPlan = serde_json::from_str(json_slice).map_err(|_| DeepSeekError {
        message: "DeepSeek 返回的活动 JSON 无法解析".into(),
        fatal_auth: false,
    })?;
    let action = match parsed
        .action
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("walk" | "move" | "roam") => ActivityAction::Walk,
        Some("patrol" | "stroll") => ActivityAction::Patrol,
        Some("hop" | "jump") => ActivityAction::Hop,
        Some("wave" | "greet") => ActivityAction::Wave,
        Some("rest" | "wait" | "idle") => ActivityAction::Rest,
        Some("look_around" | "look" | "review" | "explore") => ActivityAction::LookAround,
        Some("stretch" | "yawn") => ActivityAction::Stretch,
        Some("doze") => ActivityAction::Doze,
        Some("sit" | "sit_rest" | "sit-rest") => ActivityAction::SitRest,
        Some("sit_doze" | "sit-doze") => ActivityAction::SitDoze,
        Some("nap" | "sleep") => ActivityAction::Nap,
        Some("hum" | "sing" | "dance") => ActivityAction::Hum,
        Some("spin" | "twirl" | "turn") => ActivityAction::Spin,
        Some(name) => match all_exclusive_idle_actions()
            .find(|preset| [preset.api_name, preset.id, preset.label].contains(&name))
        {
            Some(preset)
                if exclusive_idle_actions(pet_id)
                    .iter()
                    .any(|allowed| allowed.id == preset.id) =>
            {
                preset.action
            }
            Some(_) => ActivityAction::Hum,
            None => ActivityAction::Walk,
        },
        None => ActivityAction::Walk,
    };
    let target_x = parsed
        .target_x
        .filter(|v| v.is_finite())
        .unwrap_or(fallback_x)
        .clamp(0.03, 0.97);
    let target_y = parsed
        .target_y
        .filter(|v| v.is_finite())
        .unwrap_or(fallback_y)
        .clamp(0.05, 0.96);
    let default_duration_ms = match action {
        ActivityAction::Stretch | ActivityAction::Spin => 2_400,
        ActivityAction::Doze | ActivityAction::SitDoze | ActivityAction::Nap => 4_400,
        ActivityAction::SitRest => 4_200,
        ActivityAction::Hum => 3_400,
        _ => 2_800,
    };
    let exclusive_preset = action.exclusive_preset();
    let (duration_ms, expression, effect) = if let Some(preset) = exclusive_preset {
        // 专属动作固定时长，表情和粒子随 VRMA 进度编排。
        (preset.duration_ms, None, None)
    } else {
        (
            parsed
                .duration_ms
                .unwrap_or(default_duration_ms)
                .clamp(1_200, 6_000),
            normalize_expression(parsed.expression),
            normalize_effect(parsed.effect),
        )
    };
    let pause_ms = parsed
        .pause_ms
        .unwrap_or(DEFAULT_PAUSE_MS)
        .clamp(MIN_PAUSE_MS, MAX_PAUSE_MS);
    let mut collected_thoughts = Vec::with_capacity(MAX_THOUGHTS_PER_PLAN);
    if let Some(primary) = parsed.thought.as_deref().and_then(sanitize_thought) {
        collected_thoughts.push(primary);
    }
    if let Some(extra) = parsed.thoughts {
        for raw in extra {
            if collected_thoughts.len() >= MAX_THOUGHTS_PER_PLAN {
                break;
            }
            if let Some(clean) = sanitize_thought(&raw)
                && !collected_thoughts.iter().any(|existing| existing == &clean)
            {
                collected_thoughts.push(clean);
            }
        }
    }
    let mut thought_iter = collected_thoughts.into_iter();
    let thought = thought_iter.next();
    let follow_up_thoughts: Vec<String> = thought_iter.collect();
    Ok(PetActivityPlan {
        action,
        target_x,
        target_y,
        duration_ms,
        pause_ms,
        expression,
        effect,
        thought,
        follow_up_thoughts,
    })
}

fn action_fallback_thoughts(action: ActivityAction) -> &'static [&'static str] {
    match action {
        ActivityAction::Walk => &[
            "哒哒哒~ 换个桌面角落散散步，顺便活动活动小脚丫！",
            "这边坐久啦，我去那边溜达一圈换换风景~",
            "出发小漫步，看看桌面另一头有没有晒到阳光！",
            "轻手轻脚走过去，绝对不会打扰你专心做事~",
            "迈开小步子逛逛桌面，说不定能捡到好心情！",
        ],
        ActivityAction::Patrol => &[
            "桌面巡逻小分队出发！例行检查各个角落安不安全~",
            "认真巡逻中… 今天也要守好你的每一寸桌面领地！",
            "我去那边巡视一圈，确保所有图标都乖乖站好队~",
            "巡逻模式启动，脚步轻盈、眼神犀利！",
            "沿线巡查一下，顺便看看哪里风景最适合发呆~",
        ],
        ActivityAction::Hop => &[
            "嘿咻！原地起跳换个落脚点，今天弹性满分~",
            "蹦哒一下！把困意和无聊全都震飞出去！",
            "一二跳！感觉自己轻得像一小朵会飞的云~",
            "跳一跳活动筋骨，顺便试试今天的跳跃高度！",
            "噔噔！完美落地，给自己打个满分~",
        ],
        ActivityAction::Wave => &[
            "挥挥手打个招呼！我一直都在屏幕边陪着你哦~",
            "嗨呀~ 忙归忙，记得眨眨眼喝口温水呀！",
            "悄悄招招手，给你送上一小份今日元气补给 ✨",
            "哈喽~ 路过跟你说声加油，一切都会顺顺利利的！",
            "招招手提醒一下：肩膀放松，别一直绷着哦~",
        ],
        ActivityAction::Rest => &[
            "安静歇一会儿，脑子里飘过好多软乎乎的小点心…",
            "先在原地发会儿呆，假装自己在听海风吹过~",
            "放空三秒钟，发呆也是一种很认真的蓄力方式哦~",
            "静静守在你旁边，桌面安安静静的真舒服呀~",
            "仰头数数看不见的云朵，时间好像都变温柔了~",
        ],
        ActivityAction::LookAround => &[
            "左瞧瞧右看看，桌面今天好像藏着什么新鲜事~",
            "东张西望中… 咦，刚才是不是有个光标飞过去了？",
            "四处打量一下四周，确认主人还在认真忙碌~",
            "好奇雷达全开！这里看看那里瞅瞅，真有趣~",
            "环顾一圈领地，嗯，一切井井有条！",
        ],
        ActivityAction::Stretch => &[
            "呼——伸个大大的懒腰，全身瞬间松快好多呀！",
            "拉拉筋骨咔哒响，你也顺便抬抬手活动肩膀吧~",
            "伸个懒腰充充电，待会儿继续元气满满地值守！",
            "嗯唔… 舒展一下好舒服，差点就要踮起脚尖了~",
            "做套桌面伸展操，久坐可不能忘了放松腰背哦~",
        ],
        ActivityAction::Doze => &[
            "呼噜… 趁现在风平浪静，偷偷眯一小会儿…",
            "眼皮有点沉沉的，梦里好像飘来烤面包的香味…",
            "zZ… 放心啦，只要有动静我一秒钟就能醒过来！",
            "屏幕边暖洋洋的，蜷起来打个小盹太惬意啦…",
            "充电 5% 小憩中，嘘——让我再赖两秒钟床~",
        ],
        ActivityAction::Hum => &[
            "啦啦啦~ 哼一首只有桌面听得见的开心小调 ♪",
            "跟着心里的小节拍摇摇晃晃，心情一下子亮起来！",
            "哒哒哒~ 自带轻松 BGM，陪你把时间变轻快 ♪",
            "即兴哼两句小曲，希望好运也跟着旋律溜进来~",
            "左摇摇右摆摆，忙碌间隙也要保留一点好心情 ♪",
        ],
        ActivityAction::Spin => &[
            "嗖地转个圈！360 度全方位巡查完毕，安全无虞~",
            "原地转个漂亮的圈，刚刚有没有看到残影呀？",
            "转一圈透透气，顺便展示一下今天的轻盈身法~",
            "东南西北全部扫描一遍，发现可爱的主人一位！",
            "转个身换个视角看桌面，感觉整片屏幕都更宽阔了~",
        ],
        ActivityAction::SitRest => &[
            "先坐下来晃晃脚，顺便歇一歇小腿~",
            "席地而坐吹吹屏幕微风，好惬意呀！",
            "坐着发会儿呆，有任务我立马弹起来！",
        ],
        ActivityAction::SitDoze => &[
            "坐着坐着眼皮就开始打架了… 呼噜…",
            "轻轻点个头打个小盹，绝对不会睡过头！",
            "zZ… 坐着打盹也很稳当呢…",
        ],
        ActivityAction::Nap => &[
            "蜷成一小团充会儿电，晚安五秒钟~",
            "暖呼呼的，趴一会儿恢复满格元气…",
            "呼——小睡片刻，随时待命！",
        ],
        _ => {
            &action
                .exclusive_preset()
                .expect("专属动作应有预设")
                .thoughts
        }
    }
}

const ARRIVAL_FOLLOW_UP_THOUGHTS: &[&str] = &[
    "安全抵达！这边视野真开阔，先在这儿落脚吧~",
    "到站啦~ 走动一下果然精神多了！",
    "嗯嗯，这个角落刚刚好，既不挡视线又很舒服~",
    "巡查完毕！一切正常，继续乖乖在这里陪你~",
    "呼，走到这边感觉空气都清新了一点点，嘿嘿~",
    "这里当临时观察哨不错，有新消息我立马提醒你！",
    "站稳啦~ 要不要顺便休息一分钟喝口水呀？",
    "走完这一小段路，感觉自己今天运动量达标了！",
];

const PAUSE_FOLLOW_UP_THOUGHTS: &[&str] = &[
    "悄悄提醒一下：坐久了记得眨眨眼、喝口温水哦~",
    "在想一个严肃的问题… 等会儿要不要去另一边逛逛呢？",
    "待在你屏幕旁边听键盘敲打的声音，感觉好安心呀~",
    "脑子里突然冒出热奶茶和小曲奇的画面，馋啦…",
    "一切稳稳当当的，我就在这里安静给你打气 ✨",
    "风平浪静的时候，摸摸头或者投喂点心我都超欢迎哦~",
    "偷偷数了数今天走了几步，感觉自己是最勤快的小桌宠！",
    "不知道窗外现在是什么天气呢，希望是个好心情的日子~",
    "歇一会儿攒足元气，待会儿再去别处探险！",
    "肩颈放松一下下吧，别一直低头盯着屏幕呀~",
    "嘿嘿，安安静静陪着你度过这一小段时光真好~",
    "感觉灵感正在悄悄靠近中，我先不出声打扰，轻轻挥挥爪~",
];

fn pick_fresh_thought(pool: &[&'static str], exclude: &[String], seed: u64) -> Option<String> {
    if pool.is_empty() {
        return None;
    }
    let fresh: Vec<&'static str> = pool
        .iter()
        .copied()
        .filter(|line| !exclude.iter().any(|used| used == line))
        .collect();
    let candidates = if fresh.is_empty() { pool } else { &fresh };
    let index = (seed as usize) % candidates.len();
    Some(candidates[index].to_owned())
}

pub fn enrich_plan_thoughts(plan: &mut PetActivityPlan, recent_thoughts: &[String], seed: u64) {
    let mut exclude = recent_thoughts.to_vec();
    if let Some(existing) = &plan.thought {
        exclude.push(existing.clone());
    }
    for line in &plan.follow_up_thoughts {
        exclude.push(line.clone());
    }

    if plan.thought.is_none()
        && let Some(line) =
            pick_fresh_thought(action_fallback_thoughts(plan.action), &exclude, seed)
    {
        exclude.push(line.clone());
        plan.thought = Some(line);
    }

    if plan.follow_up_thoughts.is_empty()
        && (matches!(plan.action, ActivityAction::Walk | ActivityAction::Patrol)
            || plan.pause_ms >= 15_000)
    {
        let pool = if matches!(plan.action, ActivityAction::Walk | ActivityAction::Patrol) {
            ARRIVAL_FOLLOW_UP_THOUGHTS
        } else {
            PAUSE_FOLLOW_UP_THOUGHTS
        };
        if let Some(line) =
            pick_fresh_thought(pool, &exclude, seed.wrapping_mul(31).wrapping_add(7))
        {
            plan.follow_up_thoughts.push(line);
        }
    }
}

pub fn pause_thought_delays_ms(pause_ms: u64, count: usize) -> Vec<u64> {
    if count == 0 || pause_ms < MIN_PAUSE_THOUGHT_GAP_MS + MIN_PAUSE_TAIL_MS {
        return Vec::new();
    }
    let max_fit = ((pause_ms - MIN_PAUSE_TAIL_MS) / MIN_PAUSE_THOUGHT_GAP_MS) as usize;
    let deliver = count.min(max_fit);
    if deliver == 0 {
        return Vec::new();
    }
    let max_step = (pause_ms - MIN_PAUSE_TAIL_MS) / deliver as u64;
    let even_step = pause_ms / (deliver as u64 + 1);
    let step = even_step.max(MIN_PAUSE_THOUGHT_GAP_MS).min(max_step);
    vec![step; deliver]
}

fn ease_in_out_cubic(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
    }
}

pub struct AutonomyRuntime {
    status: RwLock<DeepSeekActivityStatus>,
    interrupt_gen: AtomicU64,
    last_interaction_ms: AtomicU64,
    manual_trigger: AtomicBool,
    wake: watch::Sender<u64>,
    exit: watch::Sender<bool>,
    worker: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl Default for AutonomyRuntime {
    fn default() -> Self {
        let (wake, _) = watch::channel(0u64);
        let (exit, _) = watch::channel(false);
        Self {
            status: RwLock::new(DeepSeekActivityStatus::default()),
            interrupt_gen: AtomicU64::new(0),
            last_interaction_ms: AtomicU64::new(0),
            manual_trigger: AtomicBool::new(false),
            wake,
            exit,
            worker: Mutex::new(None),
        }
    }
}

impl AutonomyRuntime {
    pub fn status(&self) -> DeepSeekActivityStatus {
        self.status.read().unwrap().clone()
    }

    fn set_status(&self, app: &tauri::AppHandle, next: DeepSeekActivityStatus) {
        let changed = {
            let mut current = self.status.write().unwrap();
            if *current == next {
                false
            } else {
                *current = next.clone();
                true
            }
        };
        if changed {
            let _ = app.emit("pet:activity-status", next);
        }
    }

    pub fn notify_wake(&self) {
        let next = self.wake.borrow().wrapping_add(1);
        let _ = self.wake.send(next);
    }

    pub fn notify_user_interaction(&self) {
        self.interrupt_gen.fetch_add(1, Ordering::SeqCst);
        self.last_interaction_ms
            .store(wall_clock_ms(), Ordering::SeqCst);
    }

    pub fn request_manual_trigger(&self) {
        self.manual_trigger.store(true, Ordering::SeqCst);
        self.notify_wake();
    }

    pub fn stop(&self) {
        self.interrupt_gen.fetch_add(1, Ordering::SeqCst);
        self.exit.send_replace(true);
        self.notify_wake();
    }
}

pub(crate) fn wake(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AutonomyRuntime>() {
        state.notify_wake();
    }
}

pub(crate) fn on_settings_updated(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AutonomyRuntime>() {
        state.notify_wake();
    }
}

pub(crate) fn interrupt_user_activity(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AutonomyRuntime>() {
        state.notify_user_interaction();
    }
}

pub(crate) fn is_current_activity(app: &tauri::AppHandle, generation: u64) -> bool {
    app.state::<AutonomyRuntime>()
        .interrupt_gen
        .load(Ordering::SeqCst)
        == generation
}

fn edge_blocks_activity(app: &tauri::AppHandle) -> bool {
    let edge = platform::edge_state(app);
    edge.dragging || edge.side.is_some()
}

pub(crate) fn shutdown(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AutonomyRuntime>() {
        state.stop();
        let worker = state.worker.lock().unwrap().take();
        if let Some(worker) = worker {
            let _ = tauri::async_runtime::block_on(worker);
        }
    }
}

pub(crate) fn start(app: tauri::AppHandle) {
    if std::env::var_os("PET_VALIDATION_STATE").is_some()
        || std::env::var("PET_VALIDATION_PHASE").is_ok_and(|p| p == "idle" || p == "hidden")
    {
        return;
    }
    let target = app.clone();
    let worker = tauri::async_runtime::spawn(async move {
        run_loop(app).await;
    });
    *target.state::<AutonomyRuntime>().worker.lock().unwrap() = Some(worker);
}

fn load_preferences_and_pet_name() -> (Preferences, String) {
    let Ok(paths) = notification_paths() else {
        return (Preferences::default(), DEFAULT_PET_NAME.into());
    };
    let prefs = Preferences::load(&paths).unwrap_or_default();
    let name = pet_name(&paths, &prefs.pet_id);
    (prefs, name)
}

fn pet_name(paths: &AppPaths, id: &str) -> String {
    if let Some(name) = builtin_pet_name(id) {
        name.into()
    } else {
        pet_core::pet_package::describe_pet(&paths.pets.join(id))
            .map(|manifest| manifest.name)
            .unwrap_or_else(|_| "桌宠".into())
    }
}

fn is_pet_ready_for_autonomy(app: &tauri::AppHandle) -> bool {
    let playback = app.state::<platform::Playback>().snapshot();
    if !playback.visible || playback.suspended {
        return false;
    }
    if let Some(runtime) = app.try_state::<NotificationRuntime>()
        && runtime.has_urgent_attention()
    {
        return false;
    }
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WaitOutcome {
    Elapsed,
    Woken,
    Exited,
}

async fn wait_for_duration(
    duration: Duration,
    wake_rx: &mut watch::Receiver<u64>,
    exit_rx: &mut watch::Receiver<bool>,
) -> WaitOutcome {
    if *exit_rx.borrow() {
        return WaitOutcome::Exited;
    }
    tokio::select! {
        biased;
        _ = exit_rx.wait_for(|stopped| *stopped) => WaitOutcome::Exited,
        _ = wake_rx.changed() => WaitOutcome::Woken,
        _ = tokio::time::sleep(duration) => WaitOutcome::Elapsed,
    }
}

async fn wait_interruptible(
    duration: Duration,
    wake_rx: &mut watch::Receiver<u64>,
    exit_rx: &mut watch::Receiver<bool>,
) -> bool {
    wait_for_duration(duration, wake_rx, exit_rx).await != WaitOutcome::Exited
}

async fn wait_for_wake(
    wake_rx: &mut watch::Receiver<u64>,
    exit_rx: &mut watch::Receiver<bool>,
) -> bool {
    if *exit_rx.borrow() {
        return false;
    }
    tokio::select! {
        biased;
        _ = exit_rx.wait_for(|stopped| *stopped) => false,
        _ = wake_rx.changed() => true,
    }
}

fn emit_activity(app: &tauri::AppHandle, event: &PetActivityEvent) {
    let _ = app.emit_to("pet", "pet:activity", event);
}

pub(crate) fn emit_menu_expression(
    app: &tauri::AppHandle,
    expression: &'static str,
    thought: &'static str,
) {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let id = format!(
        "menu-expression:{}",
        SEQ.fetch_add(1, Ordering::Relaxed) + 1
    );
    emit_activity(
        app,
        &PetActivityEvent {
            id,
            phase: "update",
            state: None,
            idle_action: None,
            idle_action_duration_ms: None,
            expression: Some(expression.into()),
            expression_duration_ms: Some(3_000),
            effect: None,
            thought: Some(thought.into()),
            thought_duration_ms: Some(2_800),
        },
    );
}

pub(crate) fn emit_menu_idle_action(
    app: &tauri::AppHandle,
    idle_action: &'static str,
    duration_ms: u64,
    thought: &'static str,
) {
    if edge_blocks_activity(app) {
        return;
    }
    interrupt_user_activity(app);
    static SEQ: AtomicU64 = AtomicU64::new(0);
    emit_activity(
        app,
        &PetActivityEvent {
            id: format!("menu-action:{}", SEQ.fetch_add(1, Ordering::Relaxed) + 1),
            phase: "update",
            state: None,
            idle_action: Some(idle_action),
            idle_action_duration_ms: Some(duration_ms),
            expression: None,
            expression_duration_ms: None,
            effect: None,
            thought: Some(thought.into()),
            thought_duration_ms: thought_duration_ms(Some(thought), 3_600),
        },
    );
}

fn thought_duration_ms(thought: Option<&str>, base_ms: u64) -> Option<u64> {
    let chars = thought?.chars().count() as u64;
    let extra = chars.saturating_sub(14) * 80;
    Some((base_ms + extra).clamp(3_200, 6_500))
}

fn effect_payload(kind: Option<&str>, bounce: f64) -> Option<ActivityEffectPayload> {
    kind.map(|kind| {
        let ambient = matches!(kind, "zzz" | "question" | "bubble");
        ActivityEffectPayload {
            x: 0.5,
            y: 0.62,
            kind: kind.to_owned(),
            bounce: Some(if ambient { 0.0 } else { bounce }),
            count: Some(if ambient || bounce == 0.0 { 2 } else { 5 }),
        }
    })
}

pub fn range_bounds_px(ctx: &DesktopContext, range: &ActivityRange) -> (f64, f64, f64, f64) {
    let range = range.normalized();
    let min_x = (range.min_x.clamp(0.0, 1.0) * ctx.max_x).clamp(0.0, ctx.max_x);
    let max_x = (range.max_x.clamp(0.0, 1.0) * ctx.max_x).clamp(min_x, ctx.max_x);
    let min_y = (range.min_y.clamp(0.0, 1.0) * ctx.max_y).clamp(0.0, ctx.max_y);
    let max_y = (range.max_y.clamp(0.0, 1.0) * ctx.max_y).clamp(min_y, ctx.max_y);
    (min_x, max_x, min_y, max_y)
}

pub fn resolve_walk_target(
    ctx: &DesktopContext,
    range: &ActivityRange,
    target_x: f64,
    target_y: f64,
) -> (f64, f64) {
    let (min_x, max_x, min_y, max_y) = range_bounds_px(ctx, range);
    let start_x = ctx.placement.x;
    let start_y = ctx.placement.y;
    let mut end_x = (target_x * ctx.max_x).clamp(min_x, max_x);
    let mut end_y = (target_y * ctx.max_y).clamp(min_y, max_y);
    let dist = (end_x - start_x).hypot(end_y - start_y);
    if dist < 48.0 {
        let span_x = max_x - min_x;
        let span_y = max_y - min_y;
        if span_x > 96.0 {
            let shift = (span_x * 0.25).clamp(56.0, 260.0);
            let base_x = start_x.clamp(min_x, max_x);
            end_x = if base_x + shift <= max_x {
                base_x + shift
            } else {
                (base_x - shift).max(min_x)
            };
        } else if span_y > 96.0 {
            let shift = (span_y * 0.25).clamp(56.0, 260.0);
            let base_y = start_y.clamp(min_y, max_y);
            end_y = if base_y + shift <= max_y {
                base_y + shift
            } else {
                (base_y - shift).max(min_y)
            };
        }
    }
    (end_x.clamp(min_x, max_x), end_y.clamp(min_y, max_y))
}

pub fn resolve_hop_target(
    ctx: &DesktopContext,
    range: &ActivityRange,
    target_x: f64,
    target_y: f64,
) -> (f64, f64) {
    let (min_x, max_x, min_y, max_y) = range_bounds_px(ctx, range);
    let start_x = ctx.placement.x;
    let start_y = ctx.placement.y;
    let desired_x = (target_x * ctx.max_x).clamp(min_x, max_x);
    let desired_y = (target_y * ctx.max_y).clamp(min_y, max_y);
    let raw_dx = (desired_x - start_x).clamp(-200.0, 200.0);
    let raw_dy = (desired_y - start_y).clamp(-120.0, 120.0);
    (
        (start_x + raw_dx).clamp(min_x, max_x),
        (start_y + raw_dy).clamp(min_y, max_y),
    )
}

pub fn compute_walk_duration_ms(dist_px: f64, speed_multiplier: f64) -> u64 {
    let multiplier = if speed_multiplier.is_finite() {
        speed_multiplier.clamp(MIN_ACTIVITY_SPEED, MAX_ACTIVITY_SPEED)
    } else {
        1.0
    };
    let speed_px_per_sec = WALK_SPEED_PX_PER_SEC * multiplier;
    let min_ms = (MIN_WALK_DURATION_MS as f64 / multiplier).round();
    let max_ms = (MAX_WALK_DURATION_MS as f64 / multiplier).round();
    ((dist_px.max(0.0) / speed_px_per_sec) * 1000.0)
        .clamp(min_ms, max_ms)
        .round() as u64
}

pub fn compute_hop_duration_ms(speed_multiplier: f64) -> u64 {
    let multiplier = if speed_multiplier.is_finite() {
        speed_multiplier.clamp(MIN_ACTIVITY_SPEED, MAX_ACTIVITY_SPEED)
    } else {
        1.0
    };
    (BASE_HOP_DURATION_MS / multiplier)
        .clamp(MIN_HOP_DURATION_MS, MAX_HOP_DURATION_MS)
        .round() as u64
}

#[allow(clippy::too_many_arguments)]
async fn execute_plan(
    app: &tauri::AppHandle,
    state: &AutonomyRuntime,
    ctx: &DesktopContext,
    range: &ActivityRange,
    speed_multiplier: f64,
    plan: &PetActivityPlan,
    activity_id: &str,
    start_gen: u64,
    exit_rx: &mut watch::Receiver<bool>,
) -> Vec<String> {
    let interrupted = |exit: &watch::Receiver<bool>| -> bool {
        *exit.borrow()
            || state.interrupt_gen.load(Ordering::SeqCst) != start_gen
            || edge_blocks_activity(app)
            || !is_pet_ready_for_autonomy(app)
    };

    match plan.action {
        ActivityAction::Walk | ActivityAction::Patrol => {
            let start_x = ctx.placement.x;
            let start_y = ctx.placement.y;
            let (end_x, end_y) = resolve_walk_target(ctx, range, plan.target_x, plan.target_y);
            let dist = (end_x - start_x).hypot(end_y - start_y);
            let run_state = if end_x >= start_x {
                "running-right"
            } else {
                "running-left"
            };
            let walk_ms = compute_walk_duration_ms(dist, speed_multiplier);
            let has_follow_up = !plan.follow_up_thoughts.is_empty();
            let start_thought = if has_follow_up {
                plan.thought.clone()
            } else {
                None
            };
            let arrival_thought = if has_follow_up {
                plan.follow_up_thoughts.first().cloned()
            } else {
                plan.thought.clone()
            };

            emit_activity(
                app,
                &PetActivityEvent {
                    id: activity_id.to_owned(),
                    phase: "start",
                    state: Some(run_state),
                    idle_action: None,
                    idle_action_duration_ms: None,
                    expression: None,
                    expression_duration_ms: None,
                    effect: None,
                    thought_duration_ms: thought_duration_ms(start_thought.as_deref(), 3_400),
                    thought: start_thought,
                },
            );

            let started = Instant::now();
            loop {
                if interrupted(exit_rx) {
                    emit_activity(
                        app,
                        &PetActivityEvent {
                            id: activity_id.to_owned(),
                            phase: "end",
                            state: None,
                            idle_action: None,
                            idle_action_duration_ms: None,
                            expression: None,
                            expression_duration_ms: None,
                            effect: None,
                            thought: None,
                            thought_duration_ms: None,
                        },
                    );
                    return Vec::new();
                }
                let elapsed_ms = started.elapsed().as_millis() as u64;
                let progress = (elapsed_ms as f64 / walk_ms as f64).min(1.0);
                let eased = ease_in_out_cubic(progress);
                let next_pos = WindowPlacement {
                    x: start_x + (end_x - start_x) * eased,
                    y: start_y + (end_y - start_y) * eased,
                    scale: ctx.placement.scale,
                    monitor_id: ctx.placement.monitor_id.clone(),
                };
                let done = progress >= 1.0;
                let _ = platform::step_placement(app, next_pos, done, start_gen).await;
                if done {
                    break;
                }
                tokio::select! {
                    biased;
                    _ = exit_rx.wait_for(|stopped| *stopped) => break,
                    _ = tokio::time::sleep(Duration::from_millis(MOVE_STEP_MS)) => {}
                }
            }

            if interrupted(exit_rx) {
                emit_activity(
                    app,
                    &PetActivityEvent {
                        id: activity_id.to_owned(),
                        phase: "end",
                        state: None,
                        idle_action: None,
                        idle_action_duration_ms: None,
                        expression: None,
                        expression_duration_ms: None,
                        effect: None,
                        thought: None,
                        thought_duration_ms: None,
                    },
                );
                return Vec::new();
            }

            let arrival_state = if plan.action == ActivityAction::Patrol {
                Some("waving")
            } else {
                Some("idle")
            };
            emit_activity(
                app,
                &PetActivityEvent {
                    id: activity_id.to_owned(),
                    phase: "update",
                    state: arrival_state,
                    idle_action: None,
                    idle_action_duration_ms: None,
                    expression: plan.expression.clone(),
                    expression_duration_ms: plan.expression.as_ref().map(|_| 2_400),
                    effect: effect_payload(plan.effect.as_deref(), 0.85),
                    thought_duration_ms: thought_duration_ms(arrival_thought.as_deref(), 3_800),
                    thought: arrival_thought,
                },
            );
            if plan.action == ActivityAction::Patrol {
                tokio::select! {
                    biased;
                    _ = exit_rx.wait_for(|stopped| *stopped) => {}
                    _ = tokio::time::sleep(Duration::from_millis(900)) => {}
                }
            }
            emit_activity(
                app,
                &PetActivityEvent {
                    id: activity_id.to_owned(),
                    phase: "end",
                    state: None,
                    idle_action: None,
                    idle_action_duration_ms: None,
                    expression: None,
                    expression_duration_ms: None,
                    effect: None,
                    thought: None,
                    thought_duration_ms: None,
                },
            );
            if has_follow_up && !interrupted(exit_rx) {
                plan.follow_up_thoughts[1..].to_vec()
            } else {
                Vec::new()
            }
        }
        ActivityAction::Hop => {
            let start_x = ctx.placement.x;
            let start_y = ctx.placement.y;
            let (end_x, end_y) = resolve_hop_target(ctx, range, plan.target_x, plan.target_y);
            let hop_ms = compute_hop_duration_ms(speed_multiplier);

            emit_activity(
                app,
                &PetActivityEvent {
                    id: activity_id.to_owned(),
                    phase: "start",
                    state: Some("jumping"),
                    idle_action: None,
                    idle_action_duration_ms: None,
                    expression: plan.expression.clone().or_else(|| Some("excited".into())),
                    expression_duration_ms: Some(2_400),
                    effect: effect_payload(plan.effect.as_deref().or(Some("star")), 1.05),
                    thought: plan.thought.clone(),
                    thought_duration_ms: thought_duration_ms(plan.thought.as_deref(), 3_400),
                },
            );

            let started = Instant::now();
            loop {
                if interrupted(exit_rx) {
                    break;
                }
                let elapsed_ms = started.elapsed().as_millis() as u64;
                let t = (elapsed_ms as f64 / hop_ms as f64).min(1.0);
                let arc = (std::f64::consts::PI * t).sin() * 38.0;
                let next_pos = WindowPlacement {
                    x: start_x + (end_x - start_x) * t,
                    y: (start_y + (end_y - start_y) * t - arc).clamp(0.0, ctx.max_y),
                    scale: ctx.placement.scale,
                    monitor_id: ctx.placement.monitor_id.clone(),
                };
                let done = t >= 1.0;
                let _ = platform::step_placement(app, next_pos, done, start_gen).await;
                if done {
                    break;
                }
                tokio::select! {
                    biased;
                    _ = exit_rx.wait_for(|stopped| *stopped) => break,
                    _ = tokio::time::sleep(Duration::from_millis(MOVE_STEP_MS)) => {}
                }
            }
            emit_activity(
                app,
                &PetActivityEvent {
                    id: activity_id.to_owned(),
                    phase: "end",
                    state: None,
                    idle_action: None,
                    idle_action_duration_ms: None,
                    expression: None,
                    expression_duration_ms: None,
                    effect: None,
                    thought: None,
                    thought_duration_ms: None,
                },
            );
            if interrupted(exit_rx) {
                Vec::new()
            } else {
                plan.follow_up_thoughts.clone()
            }
        }
        action => {
            let (anim_state, default_effect, wait_ms) = match action {
                ActivityAction::Wave => ("waving", Some("heart"), 1_000u64),
                ActivityAction::Rest => ("waiting", None, plan.duration_ms.clamp(2_000, 5_000)),
                ActivityAction::LookAround => (
                    "review",
                    Some("sparkle"),
                    plan.duration_ms.clamp(2_000, 4_500),
                ),
                ActivityAction::Stretch => ("idle", None, plan.duration_ms.clamp(1_800, 4_500)),
                ActivityAction::Doze | ActivityAction::SitDoze | ActivityAction::Nap => {
                    ("idle", None, plan.duration_ms.clamp(2_800, 5_500))
                }
                ActivityAction::SitRest => ("idle", None, plan.duration_ms.clamp(2_600, 5_500)),
                ActivityAction::Hum => ("waving", None, plan.duration_ms.clamp(2_200, 5_000)),
                ActivityAction::Spin => ("review", None, plan.duration_ms.clamp(2_000, 4_500)),
                _ => (
                    "idle",
                    None,
                    action
                        .exclusive_preset()
                        .expect("专属动作应有预设")
                        .duration_ms,
                ),
            };
            let idle_action = action.idle_action();
            let bounce = if matches!(
                plan.action,
                ActivityAction::Wave | ActivityAction::Rest | ActivityAction::LookAround
            ) {
                0.9
            } else {
                0.0
            };
            emit_activity(
                app,
                &PetActivityEvent {
                    id: activity_id.to_owned(),
                    phase: "start",
                    state: Some(anim_state),
                    idle_action,
                    idle_action_duration_ms: idle_action.map(|_| wait_ms),
                    expression: plan.expression.clone(),
                    expression_duration_ms: plan.expression.as_ref().map(|_| wait_ms),
                    effect: effect_payload(plan.effect.as_deref().or(default_effect), bounce),
                    thought: plan.thought.clone(),
                    thought_duration_ms: thought_duration_ms(plan.thought.as_deref(), 3_600),
                },
            );
            let started = Instant::now();
            while started.elapsed().as_millis() < u128::from(wait_ms) {
                if interrupted(exit_rx) {
                    break;
                }
                tokio::select! {
                    biased;
                    _ = exit_rx.wait_for(|stopped| *stopped) => break,
                    _ = tokio::time::sleep(Duration::from_millis(120)) => {}
                }
            }
            emit_activity(
                app,
                &PetActivityEvent {
                    id: activity_id.to_owned(),
                    phase: "end",
                    state: None,
                    idle_action: None,
                    idle_action_duration_ms: None,
                    expression: None,
                    expression_duration_ms: None,
                    effect: None,
                    thought: None,
                    thought_duration_ms: None,
                },
            );
            if interrupted(exit_rx) {
                Vec::new()
            } else {
                plan.follow_up_thoughts.clone()
            }
        }
    }
}

fn push_recent_thought(recent_thoughts: &mut VecDeque<String>, thought: String) {
    if recent_thoughts.back().is_some_and(|last| last == &thought) {
        return;
    }
    if recent_thoughts.len() >= MAX_RECENT_THOUGHTS {
        recent_thoughts.pop_front();
    }
    recent_thoughts.push_back(thought);
}

#[allow(clippy::too_many_arguments)]
async fn deliver_pause_thoughts(
    app: &tauri::AppHandle,
    state: &AutonomyRuntime,
    activity_id: &str,
    pause_ms: u64,
    follow_ups: &[String],
    start_gen: u64,
    recent_thoughts: &mut VecDeque<String>,
    wake_rx: &mut watch::Receiver<u64>,
    exit_rx: &mut watch::Receiver<bool>,
) -> bool {
    let delays = pause_thought_delays_ms(pause_ms, follow_ups.len());
    let mut consumed_ms = 0u64;
    for (index, (delay_ms, line)) in delays.into_iter().zip(follow_ups.iter()).enumerate() {
        match wait_for_duration(Duration::from_millis(delay_ms), wake_rx, exit_rx).await {
            WaitOutcome::Exited => return false,
            WaitOutcome::Woken => return true,
            WaitOutcome::Elapsed => {
                consumed_ms = consumed_ms.saturating_add(delay_ms);
            }
        }
        let (latest_prefs, _) = load_preferences_and_pet_name();
        if !latest_prefs.deepseek_enabled || latest_prefs.deepseek_api_key.trim().is_empty() {
            return true;
        }
        if state.interrupt_gen.load(Ordering::SeqCst) != start_gen
            || !is_pet_ready_for_autonomy(app)
        {
            break;
        }
        emit_activity(
            app,
            &PetActivityEvent {
                id: format!("{activity_id}:mutter:{}", index + 1),
                phase: "update",
                state: None,
                idle_action: None,
                idle_action_duration_ms: None,
                expression: None,
                expression_duration_ms: None,
                effect: None,
                thought: Some(line.clone()),
                thought_duration_ms: thought_duration_ms(Some(line), 3_800),
            },
        );
        push_recent_thought(recent_thoughts, line.clone());
        let mut next = state.status();
        next.last_thought = Some(line.clone());
        next.last_updated_at_ms = Some(wall_clock_ms());
        state.set_status(app, next);
    }
    let remaining_ms = pause_ms.saturating_sub(consumed_ms);
    if remaining_ms == 0 {
        return true;
    }
    wait_interruptible(Duration::from_millis(remaining_ms), wake_rx, exit_rx).await
}

async fn run_loop(app: tauri::AppHandle) {
    let state = app.state::<AutonomyRuntime>();
    let mut wake_rx = state.wake.subscribe();
    let mut exit_rx = state.exit.subscribe();
    let client = match DeepSeekClient::new() {
        Ok(client) => client,
        Err(error) => {
            state.set_status(
                &app,
                DeepSeekActivityStatus {
                    last_error: Some(error.message),
                    ..Default::default()
                },
            );
            return;
        }
    };

    let started_at = Instant::now();
    let mut recent_actions: VecDeque<String> = VecDeque::with_capacity(MAX_HISTORY_ITEMS);
    let mut recent_thoughts: VecDeque<String> = VecDeque::with_capacity(MAX_RECENT_THOUGHTS);
    let mut recent_pet_id = String::new();
    let mut backoff = INITIAL_RETRY_BACKOFF;
    let mut blocked_auth_key_model: Option<(String, String)> = None;
    let mut seq = 0u64;

    // 启动后先等待一小段缓冲，让桌宠窗口完成初始渲染。
    if !wait_interruptible(Duration::from_secs(3), &mut wake_rx, &mut exit_rx).await {
        return;
    }

    loop {
        if *exit_rx.borrow() {
            break;
        }
        let manual = state.manual_trigger.swap(false, Ordering::SeqCst);
        let (prefs, pet_name) = load_preferences_and_pet_name();
        if recent_pet_id != prefs.pet_id {
            recent_actions.clear();
            recent_thoughts.clear();
            recent_pet_id.clone_from(&prefs.pet_id);
        }
        let api_key = prefs.deepseek_api_key.trim().to_owned();
        let model = prefs.deepseek_model.clone();
        let configured = !api_key.is_empty();
        let enabled = prefs.deepseek_enabled;

        if !configured || !enabled {
            blocked_auth_key_model = None;
            backoff = INITIAL_RETRY_BACKOFF;
            let mut next = state.status();
            next.configured = configured;
            next.enabled = enabled;
            next.running = false;
            next.model = model;
            if !configured {
                next.last_error = None;
            }
            state.set_status(&app, next);
            if !wait_for_wake(&mut wake_rx, &mut exit_rx).await {
                break;
            }
            continue;
        }

        let current_pair = (api_key.clone(), model.clone());
        if !manual && blocked_auth_key_model.as_ref() == Some(&current_pair) {
            if !wait_for_wake(&mut wake_rx, &mut exit_rx).await {
                break;
            }
            continue;
        }
        if blocked_auth_key_model.as_ref() != Some(&current_pair) {
            blocked_auth_key_model = None;
            backoff = INITIAL_RETRY_BACKOFF;
        }

        if !is_pet_ready_for_autonomy(&app) {
            let mut next = state.status();
            next.configured = true;
            next.enabled = true;
            next.running = false;
            next.model = model;
            state.set_status(&app, next);
            if !wait_interruptible(Duration::from_secs(3), &mut wake_rx, &mut exit_rx).await {
                break;
            }
            continue;
        }

        if edge_blocks_activity(&app) {
            let mut next = state.status();
            next.configured = true;
            next.enabled = true;
            next.running = false;
            next.model = model.clone();
            state.set_status(&app, next);
            if !wait_interruptible(Duration::from_secs(3), &mut wake_rx, &mut exit_rx).await {
                break;
            }
            continue;
        }

        if !manual {
            let last_interaction = state.last_interaction_ms.load(Ordering::SeqCst);
            let since = wall_clock_ms().saturating_sub(last_interaction);
            if last_interaction > 0 && since < USER_INTERACTION_COOLDOWN_MS {
                let remaining = Duration::from_millis(USER_INTERACTION_COOLDOWN_MS - since);
                if !wait_interruptible(remaining, &mut wake_rx, &mut exit_rx).await {
                    break;
                }
                continue;
            }
        }

        let start_gen = state.interrupt_gen.load(Ordering::SeqCst);
        let Some(ctx) = platform::desktop_context(&app).await else {
            if !wait_interruptible(Duration::from_secs(3), &mut wake_rx, &mut exit_rx).await {
                break;
            }
            continue;
        };
        if !is_current_activity(&app, start_gen) || edge_blocks_activity(&app) {
            continue;
        }

        let mut running_status = state.status();
        running_status.configured = true;
        running_status.enabled = true;
        running_status.running = true;
        running_status.model = model.clone();
        state.set_status(&app, running_status);

        let norm_x = if ctx.max_x > 0.0 {
            ctx.placement.x / ctx.max_x
        } else {
            0.5
        };
        let norm_y = if ctx.max_y > 0.0 {
            ctx.placement.y / ctx.max_y
        } else {
            0.5
        };
        let prompt_input = ActivityPromptInput {
            pet_id: prefs.pet_id,
            pet_name,
            work_area_width: ctx.work_area_width.round().max(1.0) as u32,
            work_area_height: ctx.work_area_height.round().max(1.0) as u32,
            current_norm_x: norm_x,
            current_norm_y: norm_y,
            activity_range: prefs.activity_range.clone(),
            active_minutes: started_at.elapsed().as_secs() / 60,
            recent_actions: recent_actions.iter().cloned().collect(),
            recent_thoughts: recent_thoughts.iter().cloned().collect(),
        };

        let plan_result = tokio::select! {
            biased;
            _ = exit_rx.wait_for(|stopped| *stopped) => break,
            result = client.plan_activity(&api_key, &model, &prompt_input) => result,
        };

        match plan_result {
            Ok(mut plan) => {
                backoff = INITIAL_RETRY_BACKOFF;
                blocked_auth_key_model = None;
                let (latest_prefs, _) = load_preferences_and_pet_name();
                if !latest_prefs.deepseek_enabled
                    || latest_prefs.deepseek_api_key.trim().is_empty()
                    || latest_prefs.pet_id != prompt_input.pet_id
                {
                    continue;
                }
                let mut pause_follow_ups = Vec::new();
                let mut activity_id = String::new();
                if state.interrupt_gen.load(Ordering::SeqCst) == start_gen
                    && is_pet_ready_for_autonomy(&app)
                    && !edge_blocks_activity(&app)
                {
                    seq = seq.wrapping_add(1);
                    let recent_list: Vec<String> = recent_thoughts.iter().cloned().collect();
                    enrich_plan_thoughts(&mut plan, &recent_list, seq ^ wall_clock_ms());
                    activity_id = format!("deepseek-activity:{seq}");
                    pause_follow_ups = execute_plan(
                        &app,
                        &state,
                        &ctx,
                        &latest_prefs.activity_range,
                        latest_prefs.activity_speed,
                        &plan,
                        &activity_id,
                        start_gen,
                        &mut exit_rx,
                    )
                    .await;
                    let summary = format!(
                        "{}({:.2},{:.2})",
                        plan.action.api_name(),
                        plan.target_x,
                        plan.target_y
                    );
                    if recent_actions.len() >= MAX_HISTORY_ITEMS {
                        recent_actions.pop_front();
                    }
                    recent_actions.push_back(summary);
                    if let Some(thought) = &plan.thought {
                        push_recent_thought(&mut recent_thoughts, thought.clone());
                    }
                    let displayed_thought =
                        if matches!(plan.action, ActivityAction::Walk | ActivityAction::Patrol)
                            && !plan.follow_up_thoughts.is_empty()
                        {
                            let arrival = plan.follow_up_thoughts[0].clone();
                            push_recent_thought(&mut recent_thoughts, arrival.clone());
                            Some(arrival)
                        } else {
                            plan.thought.clone()
                        };
                    state.set_status(
                        &app,
                        DeepSeekActivityStatus {
                            configured: true,
                            enabled: true,
                            running: true,
                            model: model.clone(),
                            last_action: Some(plan.action.label_zh().into()),
                            last_thought: displayed_thought,
                            last_updated_at_ms: Some(wall_clock_ms()),
                            last_error: None,
                        },
                    );
                }
                let keep_running = if !pause_follow_ups.is_empty() && !activity_id.is_empty() {
                    deliver_pause_thoughts(
                        &app,
                        &state,
                        &activity_id,
                        plan.pause_ms,
                        &pause_follow_ups,
                        start_gen,
                        &mut recent_thoughts,
                        &mut wake_rx,
                        &mut exit_rx,
                    )
                    .await
                } else {
                    wait_interruptible(
                        Duration::from_millis(plan.pause_ms),
                        &mut wake_rx,
                        &mut exit_rx,
                    )
                    .await
                };
                if !keep_running {
                    break;
                }
            }
            Err(error) => {
                eprintln!("桌宠 DeepSeek 自由活动调用失败：{}", error.message);
                let mut failed = state.status();
                failed.configured = true;
                failed.enabled = true;
                failed.running = !error.fatal_auth;
                failed.model = model.clone();
                failed.last_updated_at_ms = Some(wall_clock_ms());
                failed.last_error = Some(error.message);
                state.set_status(&app, failed);

                if error.fatal_auth {
                    blocked_auth_key_model = Some(current_pair);
                    if !wait_for_wake(&mut wake_rx, &mut exit_rx).await {
                        break;
                    }
                } else {
                    let wait = backoff;
                    backoff = (backoff * 2).min(MAX_RETRY_BACKOFF);
                    if !wait_interruptible(wait, &mut wake_rx, &mut exit_rx).await {
                        break;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, extract::State, http::HeaderMap, http::StatusCode, routing::post};
    use std::sync::Arc;
    use tokio::net::TcpListener;

    #[test]
    fn deep_idle_actions_parse_aliases_and_preserve_choreography_for_deepseek() {
        for (action, api, id, label, duration_ms) in [
            (
                ActivityAction::DeepDance,
                "deep_dance",
                "deep-dance",
                "深海摇摆舞",
                4_800,
            ),
            (
                ActivityAction::DeepBubbleBlow,
                "deep_bubble_blow",
                "deep-bubble-blow",
                "吹深海泡泡",
                4_200,
            ),
            (
                ActivityAction::DeepThinkEureka,
                "deep_think_eureka",
                "deep-think-eureka",
                "深度思考顿悟",
                4_600,
            ),
            (
                ActivityAction::DeepMaidCurtsy,
                "deep_maid_curtsy",
                "deep-maid-curtsy",
                "鲸尾女仆礼",
                3_800,
            ),
            (
                ActivityAction::DeepTailBoogie,
                "deep_tail_boogie",
                "deep-tail-boogie",
                "鲸尾律动摇",
                4_000,
            ),
        ] {
            assert_eq!(action.api_name(), api);
            assert_eq!(action.idle_action(), Some(id));
            assert_eq!(action.label_zh(), label);
            for alias in [api, id, label] {
                let raw = serde_json::json!({
                    "action": alias, "durationMs": 1_500, "expression": "sad", "effect": "zzz"
                })
                .to_string();
                let mut plan = parse_activity_plan_for_pet(&raw, 0.5, 0.5, "deep-3d").unwrap();
                assert_eq!(plan.action, action);
                assert_eq!(plan.duration_ms, duration_ms);
                assert_eq!(plan.expression, None);
                assert_eq!(plan.effect, None);
                enrich_plan_thoughts(&mut plan, &[], 0);
                assert!(plan.thought.as_ref().is_some_and(|line| !line.is_empty()));
                for fallback in [
                    parse_activity_plan(&raw, 0.5, 0.5),
                    parse_activity_plan_for_pet(&raw, 0.5, 0.5, "chatgpt-dragon-3d"),
                ] {
                    let fallback = fallback.unwrap();
                    assert_eq!(fallback.action, ActivityAction::Hum);
                    assert_eq!(fallback.action.idle_action(), Some("hum-sway"));
                }
            }
        }
    }

    #[test]
    fn mio_idle_actions_use_fixed_choreography_and_pet_scoped_aliases() {
        let expected = [
            (
                ActivityAction::MioZephyrDance,
                "mio_zephyr_dance",
                "mio-zephyr-dance",
                "疾风跃动舞",
                4_800,
            ),
            (
                ActivityAction::MioFluteSerenade,
                "mio_flute_serenade",
                "mio-flute-serenade",
                "送行之笛",
                5_000,
            ),
            (
                ActivityAction::MioRingFlourish,
                "mio_ring_flourish",
                "mio-ring-flourish",
                "双环演武",
                4_400,
            ),
            (
                ActivityAction::MioEarTwitch,
                "mio_ear_twitch",
                "mio-ear-twitch",
                "猫耳雷达",
                4_000,
            ),
            (
                ActivityAction::MioDiaryJot,
                "mio_diary_jot",
                "mio-diary-jot",
                "写进日记",
                4_600,
            ),
        ];
        assert_eq!(exclusive_idle_actions(MIO_PET_ID).len(), expected.len());
        for (action, api_name, id, label, duration_ms) in expected {
            assert_eq!(action.api_name(), api_name);
            assert_eq!(action.idle_action(), Some(id));
            assert_eq!(action.label_zh(), label);
            assert_eq!(
                find_exclusive_idle_action(id).unwrap().duration_ms,
                duration_ms
            );
            for alias in [api_name, id, label] {
                let raw = serde_json::json!({
                    "action": alias, "durationMs": 1_500, "expression": "sad", "effect": "zzz",
                })
                .to_string();
                let mut plan = parse_activity_plan_for_pet(&raw, 0.5, 0.5, MIO_PET_ID).unwrap();
                assert_eq!(plan.action, action);
                assert_eq!(plan.duration_ms, duration_ms);
                assert_eq!(plan.expression, None);
                assert_eq!(plan.effect, None);
                enrich_plan_thoughts(&mut plan, &[], 0);
                assert!(plan.thought.as_ref().is_some_and(|line| !line.is_empty()));
                for other in [DEEPSEEK_PET_ID, "chatgpt-dragon-3d", ""] {
                    let fallback = parse_activity_plan_for_pet(&raw, 0.5, 0.5, other).unwrap();
                    assert_eq!(fallback.action, ActivityAction::Hum);
                    assert_eq!(fallback.action.idle_action(), Some("hum-sway"));
                }
            }
        }
        for preset in DEEP_IDLE_ACTIONS {
            let raw = serde_json::json!({ "action": preset.api_name }).to_string();
            let plan = parse_activity_plan_for_pet(&raw, 0.5, 0.5, MIO_PET_ID).unwrap();
            assert_eq!(plan.action, ActivityAction::Hum);
        }
    }

    #[test]
    fn parses_standard_and_reasoner_outputs_with_strict_clamping() {
        let standard = r#"{"action":"walk","targetX":1.4,"targetY":-0.2,"durationMs":9000,"pauseMs":2000,"expression":"EXCITED","effect":"HEART","thought":"去右边晒晒太阳呀~"}"#;
        let plan = parse_activity_plan(standard, 0.5, 0.5).unwrap();
        assert_eq!(plan.action, ActivityAction::Walk);
        assert!((plan.target_x - 0.97).abs() < 1e-9);
        assert!((plan.target_y - 0.05).abs() < 1e-9);
        assert_eq!(plan.duration_ms, 6_000);
        assert_eq!(plan.pause_ms, MIN_PAUSE_MS);
        assert_eq!(plan.expression.as_deref(), Some("excited"));
        assert_eq!(plan.effect.as_deref(), Some("heart"));
        assert_eq!(plan.thought.as_deref(), Some("去右边晒晒太阳呀~"));

        let reasoned = "<think>我刚才在左边，现在跳到右边巡逻吧。</think>\n```json\n{\"action\":\"patrol\",\"targetX\":0.78,\"targetY\":0.84,\"pauseMs\":18000,\"effect\":\"sparkle\",\"thought\":\"巡逻桌面角落中\"}\n```";
        let plan2 = parse_activity_plan(reasoned, 0.2, 0.8).unwrap();
        assert_eq!(plan2.action, ActivityAction::Patrol);
        assert!((plan2.target_x - 0.78).abs() < 1e-9);
        assert!((plan2.target_y - 0.84).abs() < 1e-9);
        assert_eq!(plan2.pause_ms, 18_000);
        assert_eq!(plan2.effect.as_deref(), Some("sparkle"));
        assert_eq!(plan2.thought.as_deref(), Some("巡逻桌面角落中"));
    }

    #[test]
    fn parses_stationary_actions_and_aliases() {
        for (action, aliases, idle_action, label) in [
            (
                ActivityAction::Stretch,
                &["stretch", "yawn"][..],
                "stretch",
                "伸个懒腰",
            ),
            (ActivityAction::Doze, &["doze"][..], "doze", "打个小盹"),
            (
                ActivityAction::SitRest,
                &["sit_rest", "sit"][..],
                "sit-rest",
                "坐下晃脚",
            ),
            (
                ActivityAction::SitDoze,
                &["sit_doze"][..],
                "sit-doze",
                "坐着打盹",
            ),
            (
                ActivityAction::Nap,
                &["nap", " SLEEP "][..],
                "nap",
                "蜷缩打盹",
            ),
            (
                ActivityAction::Hum,
                &["hum", "sing", "dance"][..],
                "hum-sway",
                "哼歌摇摆",
            ),
            (
                ActivityAction::Spin,
                &["spin", "twirl", "turn"][..],
                "spin-peek",
                "转圈巡视",
            ),
        ] {
            for alias in aliases {
                let raw = serde_json::json!({ "action": alias }).to_string();
                assert_eq!(parse_activity_plan(&raw, 0.5, 0.5).unwrap().action, action);
            }
            assert_eq!(action.api_name(), aliases[0]);
            assert_eq!(action.label_zh(), label);
            assert_eq!(action.idle_action(), Some(idle_action));
        }
        assert_eq!(ActivityAction::Rest.idle_action(), Some("daydream"));
        assert_eq!(
            ActivityAction::LookAround.idle_action(),
            Some("glance-around")
        );
        assert_eq!(ActivityAction::Wave.idle_action(), None);
    }

    #[test]
    fn permits_ambient_effects_and_advertises_stationary_actions() {
        let prompt = build_system_prompt();
        let plan = parse_activity_plan(r#"{"expression":" SAD "}"#, 0.5, 0.5).unwrap();
        assert_eq!(plan.expression.as_deref(), Some("sad"));
        assert!(prompt.contains("\"sad\""));
        for kind in ["zzz", "question", "bubble"] {
            let raw = serde_json::json!({ "effect": format!(" {} ", kind.to_ascii_uppercase()) });
            let plan = parse_activity_plan(&raw.to_string(), 0.5, 0.5).unwrap();
            assert_eq!(plan.effect.as_deref(), Some(kind));
            assert!(prompt.contains(&format!("\"{kind}\"")));
        }
        for effect in ["none", "unknown", "dizzy"] {
            assert_eq!(normalize_effect(Some(effect.to_owned())), None);
        }
        for action in [
            "walk",
            "rest",
            "look_around",
            "stretch",
            "doze",
            "hum",
            "spin",
        ] {
            assert!(prompt.contains(&format!("\"{action}\"")));
        }
    }

    #[test]
    fn activity_event_omits_idle_fields_for_legacy_messages() {
        let mut event = PetActivityEvent {
            id: "act".into(),
            phase: "start",
            state: Some("waiting"),
            idle_action: Some("doze"),
            idle_action_duration_ms: Some(4_400),
            expression: None,
            expression_duration_ms: None,
            effect: None,
            thought: None,
            thought_duration_ms: None,
        };
        let rich = serde_json::to_value(&event).unwrap();
        assert_eq!(rich["state"], "waiting");
        assert_eq!(rich["idleAction"], "doze");
        assert_eq!(rich["idleActionDurationMs"], 4_400);

        event.idle_action = None;
        event.idle_action_duration_ms = None;
        let legacy = serde_json::to_value(&event).unwrap();
        assert_eq!(
            legacy,
            serde_json::json!({ "id": "act", "phase": "start", "state": "waiting" })
        );
    }

    #[test]
    fn prompt_only_contains_pet_desktop_activity_context() {
        use crate::settings::ActivityRangePreset;
        let prompt = build_user_prompt(&ActivityPromptInput {
            pet_id: String::new(),
            pet_name: DEFAULT_PET_NAME.into(),
            work_area_width: 1440,
            work_area_height: 900,
            current_norm_x: 0.25,
            current_norm_y: 0.75,
            activity_range: ActivityRange::from_preset(ActivityRangePreset::Bottom),
            active_minutes: 12,
            recent_actions: vec!["walk(0.25,0.75)".into()],
            recent_thoughts: vec!["去右边晒晒太阳~".into()],
        });
        assert!(prompt.contains(DEFAULT_PET_NAME));
        assert!(prompt.contains("1440x900"));
        assert!(prompt.contains("屏幕底部"));
        assert!(prompt.contains("x=0.00..1.00, y=0.70..1.00"));
        assert!(prompt.contains("x=0.25, y=0.75"));
        assert!(prompt.contains("walk(0.25,0.75)"));
        assert!(prompt.contains("去右边晒晒太阳~"));
    }

    #[test]
    fn activity_prompt_uses_builtin_vrm_name_and_scopes_deep_idle_actions() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(dir.path());
        let mut input = ActivityPromptInput {
            pet_id: "chatgpt-dragon-3d".into(),
            pet_name: pet_name(&paths, "chatgpt-dragon-3d"),
            work_area_width: 1440,
            work_area_height: 900,
            current_norm_x: 0.5,
            current_norm_y: 0.5,
            activity_range: ActivityRange::default(),
            active_minutes: 0,
            recent_actions: Vec::new(),
            recent_thoughts: Vec::new(),
        };
        let prompt = build_user_prompt(&input);
        assert!(prompt.contains("ChatGPT娘"));
        input.pet_id = DEEPSEEK_PET_ID.into();
        input.pet_name = pet_name(&paths, DEEPSEEK_PET_ID);
        let deep_prompt = build_user_prompt(&input);
        for preset in DEEP_IDLE_ACTIONS {
            assert!(!prompt.contains(preset.api_name));
            assert!(deep_prompt.contains(preset.api_name));
            assert!(deep_prompt.contains(preset.label));
        }
    }

    #[test]
    fn mio_prompt_includes_persona_and_only_mio_exclusive_actions() {
        let mut input = ActivityPromptInput {
            pet_id: MIO_PET_ID.into(),
            pet_name: "Mio".into(),
            work_area_width: 1440,
            work_area_height: 900,
            current_norm_x: 0.5,
            current_norm_y: 0.5,
            activity_range: ActivityRange::default(),
            active_minutes: 0,
            recent_actions: Vec::new(),
            recent_thoughts: Vec::new(),
        };
        let mio_prompt = build_user_prompt(&input);
        for detail in [
            "《异度神剑3》",
            "弥央（Mio）",
            "猫耳",
            "红发卡",
            "送行者",
            "长笛",
            "双环",
            "疾风士",
            "日记",
            "Bug",
            "并肩",
        ] {
            assert!(mio_prompt.contains(detail), "缺少 Mio 人设细节：{detail}");
        }
        input.pet_id = DEEPSEEK_PET_ID.into();
        let deep_prompt = build_user_prompt(&input);
        for preset in MIO_IDLE_ACTIONS {
            assert!(mio_prompt.contains(&format!("{}（{}）", preset.api_name, preset.label)));
            assert!(!deep_prompt.contains(preset.api_name));
        }
        for preset in DEEP_IDLE_ACTIONS {
            assert!(!mio_prompt.contains(preset.api_name));
        }
    }

    #[test]
    fn walk_and_hop_targets_respect_configured_activity_range() {
        use crate::settings::ActivityRangePreset;
        let ctx = DesktopContext {
            placement: WindowPlacement {
                x: 600.0,
                y: 500.0,
                scale: 1.0,
                monitor_id: Some("main".into()),
            },
            work_area_width: 1440.0,
            work_area_height: 900.0,
            max_x: 1200.0,
            max_y: 580.0,
        };

        let bottom = ActivityRange::from_preset(ActivityRangePreset::Bottom);
        let (x, y) = resolve_walk_target(&ctx, &bottom, 0.2, 0.1);
        assert!((x - 240.0).abs() < 1e-6);
        assert!((y - 580.0 * 0.7).abs() < 1e-6);

        let right_edge = ActivityRange::from_preset(ActivityRangePreset::RightEdge);
        let (rx, ry) = resolve_walk_target(&ctx, &right_edge, 0.1, 0.4);
        assert!((rx - 1200.0 * 0.75).abs() < 1e-6);
        assert!((ry - 580.0 * 0.4).abs() < 1e-6);

        let custom = ActivityRange {
            preset: ActivityRangePreset::Custom,
            min_x: 0.2,
            max_x: 0.4,
            min_y: 0.5,
            max_y: 0.8,
        };
        let (hx, hy) = resolve_hop_target(&ctx, &custom, 0.9, 0.1);
        assert!((240.0..=480.0).contains(&hx));
        assert!((290.0..=464.0).contains(&hy));
    }

    #[test]
    fn walk_and_hop_durations_scale_with_activity_speed_and_bounds() {
        // 基准 1.0x：525px / 175px/s = 3000ms
        assert_eq!(compute_walk_duration_ms(525.0, 1.0), 3_000);
        // 0.5x 慢速：速度减半，时长翻倍，且上限随之放宽到 8400ms
        assert_eq!(compute_walk_duration_ms(525.0, 0.5), 6_000);
        assert_eq!(compute_walk_duration_ms(2000.0, 0.5), 8_400);
        assert_eq!(compute_walk_duration_ms(10.0, 0.5), 1_800);
        // 2.0x 快速：速度翻倍，时长减半，上下限同步缩放到 450..=2100ms
        assert_eq!(compute_walk_duration_ms(525.0, 2.0), 1_500);
        assert_eq!(compute_walk_duration_ms(2000.0, 2.0), 2_100);
        assert_eq!(compute_walk_duration_ms(10.0, 2.0), 450);

        // 蹦跳时长随速率联动且在合理上下限内
        assert_eq!(compute_hop_duration_ms(1.0), 760);
        assert_eq!(compute_hop_duration_ms(0.5), 1_200);
        assert_eq!(compute_hop_duration_ms(2.0), 450);
    }

    #[derive(Default)]
    struct MockServerState {
        captured: Mutex<Vec<(String, serde_json::Value)>>,
        next_status: Mutex<u16>,
        next_body: Mutex<String>,
    }

    async fn mock_chat_completions(
        State(state): State<Arc<MockServerState>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> (StatusCode, Json<serde_json::Value>) {
        let auth = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        state.captured.lock().unwrap().push((auth, body));
        let status = *state.next_status.lock().unwrap();
        let content = state.next_body.lock().unwrap().clone();
        if status != 200 {
            return (
                StatusCode::from_u16(status).unwrap(),
                Json(serde_json::json!({ "error": { "message": "mock error" } })),
            );
        }
        (
            StatusCode::OK,
            Json(serde_json::json!({
                "choices": [{
                    "message": { "role": "assistant", "content": content }
                }]
            })),
        )
    }

    #[tokio::test]
    async fn client_calls_deepseek_endpoint_for_chat_and_reasoner_and_handles_auth_errors() {
        let mock = Arc::new(MockServerState {
            captured: Mutex::new(Vec::new()),
            next_status: Mutex::new(200),
            next_body: Mutex::new(
                r#"{"action":"hop","targetX":0.62,"targetY":0.7,"durationMs":2000,"pauseMs":15000,"effect":"star","thought":"跳一跳活动筋骨！"}"#.into(),
            ),
        });
        let app = Router::new()
            .route("/chat/completions", post(mock_chat_completions))
            .with_state(mock.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let client =
            DeepSeekClient::with_endpoint(format!("http://{addr}/chat/completions")).unwrap();
        let input = ActivityPromptInput {
            pet_id: String::new(),
            pet_name: DEFAULT_PET_NAME.into(),
            work_area_width: 1440,
            work_area_height: 900,
            current_norm_x: 0.4,
            current_norm_y: 0.7,
            activity_range: ActivityRange::default(),
            active_minutes: 3,
            recent_actions: vec![],
            recent_thoughts: vec![],
        };

        // 1. deepseek-chat 请求带 response_format 和 temperature
        let plan = client
            .plan_activity("sk-test-secret-1234", "deepseek-chat", &input)
            .await
            .unwrap();
        assert_eq!(plan.action, ActivityAction::Hop);
        assert_eq!(plan.thought.as_deref(), Some("跳一跳活动筋骨！"));

        // 2. deepseek-reasoner 请求不发送 temperature 和 json response_format，可解析 <think> 输出
        *mock.next_body.lock().unwrap() =
            "<think>先想想去哪儿</think>{\"action\":\"wave\",\"targetX\":0.4,\"targetY\":0.7,\"pauseMs\":20000,\"effect\":\"heart\",\"thought\":\"嗨，休息一下吧\"}".into();
        let plan2 = client
            .plan_activity("sk-test-secret-1234", "deepseek-reasoner", &input)
            .await
            .unwrap();
        assert_eq!(plan2.action, ActivityAction::Wave);
        assert_eq!(plan2.thought.as_deref(), Some("嗨，休息一下吧"));

        // 3. 401 标记为 fatal_auth 且绝不回显 API Key
        *mock.next_status.lock().unwrap() = 401;
        let err = client
            .test_connection("sk-test-secret-1234", "deepseek-chat")
            .await
            .unwrap_err();
        assert!(err.fatal_auth);
        assert!(err.message.contains("401"));
        assert!(!err.message.contains("sk-test-secret-1234"));

        // 验证发送的请求格式
        let captured = mock.captured.lock().unwrap();
        assert_eq!(captured.len(), 3);
        assert_eq!(captured[0].0, "Bearer sk-test-secret-1234");
        assert_eq!(captured[0].1["model"], "deepseek-chat");
        assert_eq!(captured[0].1["response_format"]["type"], "json_object");
        assert!(captured[0].1.get("temperature").is_some());

        assert_eq!(captured[1].1["model"], "deepseek-reasoner");
        assert!(captured[1].1.get("response_format").is_none());
        assert!(captured[1].1.get("temperature").is_none());

        server.abort();
    }

    #[test]
    fn thought_sanitization_keeps_longer_sentences_and_scales_reading_duration() {
        let forty_five =
            "今天桌面好安静呀，我去右边巡逻一圈顺便伸个大大的懒腰，等你忙完随时可以叫我一起玩哦~";
        assert!(forty_five.chars().count() > 36 && forty_five.chars().count() <= MAX_THOUGHT_CHARS);
        assert_eq!(sanitize_thought(forty_five).as_deref(), Some(forty_five));

        let too_long: String = "喵".repeat(MAX_THOUGHT_CHARS + 10);
        let sanitized = sanitize_thought(&too_long).unwrap();
        assert_eq!(sanitized.chars().count(), MAX_THOUGHT_CHARS + 1);
        assert!(sanitized.ends_with('…'));

        assert_eq!(thought_duration_ms(None, 3_600), None);
        assert_eq!(thought_duration_ms(Some("出去逛逛~"), 3_600), Some(3_600));
        let long_ms = thought_duration_ms(Some(forty_five), 3_600).unwrap();
        assert!(long_ms > 3_600 && long_ms <= 6_500);
    }

    #[test]
    fn parses_multi_beat_thoughts_with_dedup_and_cap() {
        let payload = serde_json::json!({
            "action": "patrol",
            "targetX": 0.72,
            "targetY": 0.65,
            "thought": "出发巡逻左边角落啦~",
            "thoughts": [
                "出发巡逻左边角落啦~",
                "  ",
                "嗯嗯，这边风景很安静！",
                "顺便提醒主人喝口水哦~",
                "第四句超出上限会被忽略"
            ]
        });
        let plan = parse_activity_plan(&payload.to_string(), 0.5, 0.5).unwrap();
        assert_eq!(plan.thought.as_deref(), Some("出发巡逻左边角落啦~"));
        assert_eq!(
            plan.follow_up_thoughts,
            vec!["嗯嗯，这边风景很安静！", "顺便提醒主人喝口水哦~"]
        );

        let array_only = serde_json::json!({
            "action": "stretch",
            "thoughts": ["呼——伸个懒腰！", "肩膀都松快了~"]
        });
        let plan2 = parse_activity_plan(&array_only.to_string(), 0.5, 0.5).unwrap();
        assert_eq!(plan2.thought.as_deref(), Some("呼——伸个懒腰！"));
        assert_eq!(plan2.follow_up_thoughts, vec!["肩膀都松快了~"]);
    }

    #[test]
    fn enriches_missing_and_follow_up_thoughts_without_repeating_recent_lines() {
        let mut plan = parse_activity_plan(
            r#"{"action":"walk","targetX":0.8,"targetY":0.7,"pauseMs":20000,"thought":""}"#,
            0.3,
            0.7,
        )
        .unwrap();
        assert!(plan.thought.is_none());
        assert!(plan.follow_up_thoughts.is_empty());

        let first_walk = action_fallback_thoughts(ActivityAction::Walk)[0].to_owned();
        let first_arrival = ARRIVAL_FOLLOW_UP_THOUGHTS[0].to_owned();
        let recent = vec![first_walk.clone(), first_arrival.clone()];

        enrich_plan_thoughts(&mut plan, &recent, 0);
        let primary = plan.thought.as_deref().expect("应补全主碎碎念");
        assert_ne!(primary, first_walk);
        assert_eq!(plan.follow_up_thoughts.len(), 1);
        assert_ne!(plan.follow_up_thoughts[0], first_arrival);
        assert_ne!(plan.follow_up_thoughts[0], primary);

        // 已有 follow_up_thoughts 时保持模型原始输出，不再额外追加
        let mut rich = parse_activity_plan(
            r#"{"action":"hum","pauseMs":24000,"thought":"啦啦啦~","thoughts":["节拍不错♪"]}"#,
            0.5,
            0.5,
        )
        .unwrap();
        enrich_plan_thoughts(&mut rich, &[], 5);
        assert_eq!(rich.thought.as_deref(), Some("啦啦啦~"));
        assert_eq!(rich.follow_up_thoughts, vec!["节拍不错♪"]);
    }

    #[test]
    fn schedules_pause_thoughts_with_comfortable_spacing_and_tail_margin() {
        assert!(pause_thought_delays_ms(16_000, 0).is_empty());
        assert!(pause_thought_delays_ms(8_000, 1).is_empty());
        assert_eq!(pause_thought_delays_ms(16_000, 1), vec![8_000]);
        assert_eq!(pause_thought_delays_ms(24_000, 2), vec![8_000, 8_000]);
        // 12 秒休息只容得下 1 句，避免紧挨下一次活动
        assert_eq!(pause_thought_delays_ms(12_000, 2), vec![6_000]);
        assert_eq!(pause_thought_delays_ms(10_000, 1), vec![6_000]);
    }
}
