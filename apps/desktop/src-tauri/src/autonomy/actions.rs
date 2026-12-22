//! 自由活动动作枚举，以及 DeepSeek 娘、Mio 专属待机动作的共享目录（菜单与自主活动共用时长和开场台词）。

use super::{DEEPSEEK_PET_ID, MIO_PET_ID};
use serde::{Deserialize, Serialize};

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
    pub(super) action: ActivityAction,
    pub(super) api_name: &'static str,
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

pub(super) fn all_exclusive_idle_actions() -> impl Iterator<Item = &'static PetIdleAction> {
    DEEP_IDLE_ACTIONS.iter().chain(MIO_IDLE_ACTIONS)
}

pub(crate) fn find_exclusive_idle_action(id: &str) -> Option<&'static PetIdleAction> {
    all_exclusive_idle_actions().find(|preset| preset.id == id)
}

impl ActivityAction {
    pub(super) fn exclusive_preset(self) -> Option<&'static PetIdleAction> {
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

    pub(super) fn idle_action(self) -> Option<&'static str> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::autonomy::plan::{
        enrich_plan_thoughts, parse_activity_plan, parse_activity_plan_for_pet,
    };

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
}
