//! 发往前端的 pet:activity 事件，以及托盘菜单触发的表情与专属动作。

use super::{interrupt_user_activity, motion::Locomotion, runner::edge_blocks_activity};
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Emitter;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locomotion: Option<Locomotion>,
}

pub(super) fn emit_activity(app: &tauri::AppHandle, event: &PetActivityEvent) {
    let _ = app.emit_to("pet", "pet:activity", event);
}

pub(super) fn emit_activity_end(app: &tauri::AppHandle, id: &str) {
    emit_activity(
        app,
        &PetActivityEvent {
            id: id.to_owned(),
            phase: "end",
            state: None,
            idle_action: None,
            idle_action_duration_ms: None,
            expression: None,
            expression_duration_ms: None,
            effect: None,
            thought: None,
            thought_duration_ms: None,
            locomotion: None,
        },
    );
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
            locomotion: None,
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
            locomotion: None,
        },
    );
}

pub(super) fn thought_duration_ms(thought: Option<&str>, base_ms: u64) -> Option<u64> {
    let chars = thought?.chars().count() as u64;
    let extra = chars.saturating_sub(14) * 80;
    Some((base_ms + extra).clamp(3_200, 6_500))
}

pub(super) fn effect_payload(kind: Option<&str>, bounce: f64) -> Option<ActivityEffectPayload> {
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

#[cfg(test)]
mod tests {
    use super::*;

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
            locomotion: None,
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
}
