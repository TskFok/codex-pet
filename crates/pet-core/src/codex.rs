//! Codex 回合身份与校准标记。时间水位只来自宿主 UUIDv7，绝不使用接收时间排序。
use uuid::{Uuid, Variant};

pub fn turn_uuid(id: &str) -> Option<Uuid> {
    let uuid = Uuid::try_parse(id).ok()?;
    (id.len() == 36 && uuid.get_version_num() == 7 && uuid.get_variant() == Variant::RFC4122)
        .then_some(uuid)
}

/// 低四位留给同回合阶段。相同毫秒内由归约器比较完整 UUID，避免截断碰撞。
pub fn sequence(id: &str, ordinal: Option<u64>, ended: bool) -> Option<u64> {
    let anchor = turn_uuid(id)
        .map(|uuid| (uuid.as_u128() >> 80) as u64)
        .or(ordinal)?;
    anchor.checked_mul(16)?.checked_add(u64::from(ended))
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum TurnState {
    Unseen,
    Started,
    Provisional,
    Confirmed,
}

/// 同一回合的暂定失败与最终记录使用不同的去重键，允许最终结果原位订正。
pub fn error_id(key: &crate::SessionKey, turn: &str) -> String {
    format!(
        "reconcile:codex:error:{}:{}:{turn}",
        key.installation_id, key.session_id
    )
}
