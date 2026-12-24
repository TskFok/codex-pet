use pet_desktop::placement::{
    EdgePeekState, EdgeSide, HEIGHT, WIDTH, WindowPlacement, WorkArea, clamp_placement,
    snap_edge_placement,
};

fn monitor(id: &str, x: f64, y: f64, w: f64, h: f64, dpi: f64) -> WorkArea {
    WorkArea {
        id: id.into(),
        x,
        y,
        width: w,
        height: h,
        scale_factor: dpi,
    }
}

#[test]
fn negative_secondary_origin_and_mixed_dpi_round_trip_local_offsets() {
    for dpi in [1., 1.5, 2.] {
        let screen = monitor("left", -2560., -300., 1920., 1200., dpi);
        let local = screen.capture(-2410., -150., 1.);
        assert_eq!((local.x, local.y), (150. / dpi, 150. / dpi));
        let fit = clamp_placement(local, std::slice::from_ref(&screen));
        assert_eq!(screen.position(&fit), (-2410., -150.));
        assert_eq!(fit.monitor_id.as_deref(), Some("left"));
    }
}

#[test]
fn removed_screen_uses_primary_work_area_and_dpi_change_clamps_bottom_right() {
    let left = monitor("removed", -2560., -300., 2560., 1600., 1.);
    let saved = left.capture(-110., 1000., 1.);
    let primary = monitor("primary", 30., 64., 1200., 900., 1.5);
    let fit = clamp_placement(saved, std::slice::from_ref(&primary));
    assert_eq!(fit.monitor_id.as_deref(), Some("primary"));
    assert_eq!(
        primary.position(&fit),
        (30. + (800. - WIDTH) * 1.5, 64. + (600. - HEIGHT) * 1.5)
    );
    let changed = monitor("primary", 30., 64., 1200., 900., 2.);
    let fit = clamp_placement(fit, std::slice::from_ref(&changed));
    assert_eq!(
        changed.position(&fit),
        (30. + (600. - WIDTH) * 2., 64. + (450. - HEIGHT) * 2.)
    );
}

#[test]
fn oversized_pet_fits_even_a_tiny_work_area_and_remains_recoverable() {
    let area = monitor("tiny", -25., 5., 80., 90., 2.);
    let fit = clamp_placement(
        WindowPlacement {
            x: 400.,
            y: -700.,
            scale: 3.,
            monitor_id: None,
        },
        &[area],
    );
    let expected_scale = (40. / WIDTH).min(45. / HEIGHT);
    assert_eq!(
        (fit.x, fit.y, fit.scale),
        (40. - WIDTH * expected_scale, 0., expected_scale)
    );
}

#[test]
fn missing_or_transient_zero_sized_work_area_keeps_the_last_valid_scale() {
    let current = WindowPlacement {
        x: 12.0,
        y: 40.0,
        scale: 1.5,
        monitor_id: Some("recovering".into()),
    };
    assert_eq!(
        clamp_placement(
            current.clone(),
            &[monitor("recovering", 0., 0., 0., 0., 2.)]
        ),
        current
    );
    assert_eq!(clamp_placement(current.clone(), &[]), current);
}

#[test]
fn edge_snap_stays_within_the_selected_monitor_at_mixed_dpi_and_scale() {
    for (screen, scale) in [
        (monitor("left", -2560., -300., 2560., 1600., 1.5), 0.75),
        (monitor("right", 20., 35., 2240., 1400., 2.), 1.5),
    ] {
        let max_x = screen.width / screen.scale_factor - WIDTH * scale;
        let threshold = 24. * scale;
        let capture =
            |x: f64| screen.capture(screen.x + x * screen.scale_factor, screen.y - 50., scale);
        for (raw_x, expected_side, snapped_x) in [
            (-130., EdgeSide::Left, 0.),
            (threshold - 1., EdgeSide::Left, 0.),
            (max_x - threshold + 1., EdgeSide::Right, max_x),
            (max_x + 120., EdgeSide::Right, max_x),
        ] {
            let (side, fit) = snap_edge_placement(capture(raw_x), &screen).unwrap();
            // 贴边时高度可略高于工作区上缘，窗口仍留在工作区内，由桌宠在窗口内上移。
            assert_eq!(
                (side, fit.x, fit.y, fit.scale),
                (expected_side, snapped_x, -50. / screen.scale_factor, scale)
            );
            let (x, _) = screen.position(&fit);
            assert!(x >= screen.x - 1e-8);
            assert!(x + WIDTH * scale * screen.scale_factor <= screen.x + screen.width + 1e-8);
        }
        assert!(snap_edge_placement(capture(threshold + 1.), &screen).is_none());
        assert!(snap_edge_placement(capture(max_x - threshold - 1.), &screen).is_none());
    }
}

#[test]
fn edge_snap_ignores_invalid_or_mismatched_work_areas_and_windows_that_fill_the_width() {
    let area = monitor("main", 0., 0., WIDTH, 900., 1.);
    assert!(snap_edge_placement(area.capture(-100., 0., 1.), &area).is_none());
    let other = monitor("other", -1920., 0., 1920., 1080., 1.);
    assert!(snap_edge_placement(area.capture(-100., 0., 0.8), &other).is_none());
    assert!(snap_edge_placement(other.capture(f64::NAN, 0., 1.), &other).is_none());
    let missing = monitor("other", 0., 0., 0., 900., 1.);
    assert!(snap_edge_placement(other.capture(-1920., 0., 1.), &missing).is_none());
}

#[test]
fn edge_state_matches_the_frontend_event_contract() {
    assert_eq!(
        serde_json::to_value(EdgePeekState {
            side: Some(EdgeSide::Right),
            dragging: true,
            rise: 0.25,
            rest_rise: 0.5,
        })
        .unwrap(),
        serde_json::json!({ "side": "right", "dragging": true, "rise": 0.25, "restRise": 0.5 })
    );
    assert_eq!(
        serde_json::to_value(EdgePeekState::default()).unwrap(),
        serde_json::json!({ "side": null, "dragging": false, "rise": 0.0, "restRise": 0.0 })
    );
}
