//! 自主活动主循环：等待唤醒与冷却、请求计划、逐帧执行移动和动作，并在失败时退避重试。

use super::{
    AutonomyRuntime, DeepSeekActivityStatus,
    actions::ActivityAction,
    client::{ActivityPromptInput, DeepSeekClient},
    events::{PetActivityEvent, effect_payload, emit_activity, thought_duration_ms},
    is_current_activity,
    motion::{
        compute_hop_duration_ms, compute_walk_duration_ms, ease_in_out_cubic, resolve_hop_target,
        resolve_walk_target,
    },
    plan::{PetActivityPlan, enrich_plan_thoughts, pause_thought_delays_ms},
};
use crate::{
    NotificationRuntime, notification_paths,
    placement::{DesktopContext, WindowPlacement},
    platform,
    settings::{ActivityRange, DEFAULT_PET_NAME, Preferences, builtin_pet_name},
};
use pet_core::{AppPaths, paths::wall_clock_ms};
use std::{
    collections::VecDeque,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::Manager;
use tokio::sync::watch;

const USER_INTERACTION_COOLDOWN_MS: u64 = 7_000;
const MOVE_STEP_MS: u64 = 33;
const MAX_HISTORY_ITEMS: usize = 6;
const MAX_RECENT_THOUGHTS: usize = 10;
const INITIAL_RETRY_BACKOFF: Duration = Duration::from_secs(15);
const MAX_RETRY_BACKOFF: Duration = Duration::from_secs(300);

pub(super) fn edge_blocks_activity(app: &tauri::AppHandle) -> bool {
    let edge = platform::edge_state(app);
    edge.dragging || edge.side.is_some()
}

fn load_preferences_and_pet_name() -> (Preferences, String) {
    let Ok(paths) = notification_paths() else {
        return (Preferences::default(), DEFAULT_PET_NAME.into());
    };
    let prefs = Preferences::load(&paths).unwrap_or_default();
    let name = pet_name(&paths, &prefs.pet_id);
    (prefs, name)
}

pub(super) fn pet_name(paths: &AppPaths, id: &str) -> String {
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

pub(super) async fn run_loop(app: tauri::AppHandle) {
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
