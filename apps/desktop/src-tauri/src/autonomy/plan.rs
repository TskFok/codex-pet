//! 把模型输出解析、钳制为活动计划，并补全、去重与排布自言自语台词。

use super::{
    actions::{ActivityAction, all_exclusive_idle_actions, exclusive_idle_actions},
    client::DeepSeekError,
};
use serde::Deserialize;

const MIN_PAUSE_MS: u64 = 10_000;
const MAX_PAUSE_MS: u64 = 35_000;
const DEFAULT_PAUSE_MS: u64 = 16_000;
const MAX_THOUGHT_CHARS: usize = 64;
const MAX_THOUGHTS_PER_PLAN: usize = 3;
const MIN_PAUSE_THOUGHT_GAP_MS: u64 = 6_000;
const MIN_PAUSE_TAIL_MS: u64 = 3_000;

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

pub(super) fn sanitize_thought(raw: &str) -> Option<String> {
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

pub(super) fn parse_activity_plan_for_pet(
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::autonomy::{client::build_system_prompt, events::thought_duration_ms};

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
