//! DeepSeek Chat Completions 客户端与活动决策提示词。
//!
//! 提示词只包含桌宠自身的桌面活动上下文，不含任何会话、代码或项目信息。

use super::{
    DEEPSEEK_PET_ID, MIO_PET_ID,
    actions::exclusive_idle_actions,
    plan::{PetActivityPlan, parse_activity_plan_for_pet, sanitize_thought},
};
use crate::settings::{ActivityRange, valid_deepseek_model};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

pub const DEEPSEEK_CHAT_COMPLETIONS_URL: &str = "https://api.deepseek.com/chat/completions";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeepSeekTestResult {
    pub ok: bool,
    pub model: String,
    pub latency_ms: u64,
    pub reply: String,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        autonomy::{
            actions::{ActivityAction, DEEP_IDLE_ACTIONS, MIO_IDLE_ACTIONS},
            runner::pet_name,
        },
        settings::DEFAULT_PET_NAME,
    };
    use axum::{Json, Router, extract::State, http::HeaderMap, http::StatusCode, routing::post};
    use parking_lot::Mutex;
    use pet_core::AppPaths;
    use std::sync::Arc;
    use tokio::net::TcpListener;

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
        state.captured.lock().push((auth, body));
        let status = *state.next_status.lock();
        let content = state.next_body.lock().clone();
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
        *mock.next_body.lock() =
            "<think>先想想去哪儿</think>{\"action\":\"wave\",\"targetX\":0.4,\"targetY\":0.7,\"pauseMs\":20000,\"effect\":\"heart\",\"thought\":\"嗨，休息一下吧\"}".into();
        let plan2 = client
            .plan_activity("sk-test-secret-1234", "deepseek-reasoner", &input)
            .await
            .unwrap();
        assert_eq!(plan2.action, ActivityAction::Wave);
        assert_eq!(plan2.thought.as_deref(), Some("嗨，休息一下吧"));

        // 3. 401 标记为 fatal_auth 且绝不回显 API Key
        *mock.next_status.lock() = 401;
        let err = client
            .test_connection("sk-test-secret-1234", "deepseek-chat")
            .await
            .unwrap_err();
        assert!(err.fatal_auth);
        assert!(err.message.contains("401"));
        assert!(!err.message.contains("sk-test-secret-1234"));

        // 验证发送的请求格式
        let captured = mock.captured.lock();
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
}
