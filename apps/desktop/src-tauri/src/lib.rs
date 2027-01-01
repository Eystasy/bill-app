use std::sync::atomic::{AtomicBool, Ordering};

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const KEYRING_SERVICE: &str = "top.okkk.bill";

/// “关闭时缩到托盘”开关（默认关闭，文档 7.3），前端通过 set_close_to_tray 设置。
struct CloseToTray(AtomicBool);

fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn quick_add(app: &tauri::AppHandle) {
    show_main(app);
    let _ = app.emit("tray://quick-add", "tray");
}

// ---- 凭据管理器（Windows Credential Manager）----

#[tauri::command]
fn secure_get(key: String) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn secure_set(key: String, value: String) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
    entry.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
fn secure_delete(key: String) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn set_close_to_tray(app: tauri::AppHandle, enabled: bool) {
    app.state::<CloseToTray>().0.store(enabled, Ordering::Relaxed);
}

fn quick_shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyB)
}

#[tauri::command]
fn set_global_shortcut(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.global_shortcut();
    let registered = manager.is_registered(quick_shortcut());
    if enabled && !registered {
        manager.register(quick_shortcut()).map_err(|e| e.to_string())?;
    } else if !enabled && registered {
        manager.unregister(quick_shortcut()).map_err(|e| e.to_string())?;
    }
    Ok(enabled)
}

#[tauri::command]
fn current_shortcut(app: tauri::AppHandle) -> Option<String> {
    app.global_shortcut()
        .is_registered(quick_shortcut())
        .then(|| "Ctrl+Alt+B".to_string())
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    show_main(&app);
}

/// 导出 Excel：弹出“另存为”，返回 false 表示用户取消。
#[tauri::command]
async fn save_export(file_name: String, data_base64: String) -> Result<bool, String> {
    let bytes = STANDARD.decode(data_base64).map_err(|e| e.to_string())?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_file_name(file_name)
        .add_filter("Excel", &["xlsx"])
        .save_file()
        .await
    else {
        return Ok(false);
    };
    file.write(&bytes).await.map_err(|e| e.to_string())?;
    Ok(true)
}

pub fn run() {

    tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if shortcut == &quick_shortcut() && event.state() == ShortcutState::Pressed {
                        quick_add(app);
                    }
                })
                .build(),
        )
        .manage(CloseToTray(AtomicBool::new(false)))
        .invoke_handler(tauri::generate_handler![
            secure_get,
            secure_set,
            secure_delete,
            set_close_to_tray,
            set_global_shortcut,
            current_shortcut,
            show_main_window,
            save_export
        ])
        .setup(move |app| {
            // 全局快捷键 Ctrl+Alt+B 唤起快速记账（注册失败不阻断启动）
            if let Err(e) = app.global_shortcut().register(quick_shortcut()) {
                eprintln!("全局快捷键 Ctrl+Alt+B 注册失败: {e}");
            }

            // 系统托盘：快速记账 / 打开 / 退出
            let quick_item = MenuItem::with_id(app, "quick-add", "快速记账", true, None::<&str>)?;
            let open_item = MenuItem::with_id(app, "open", "打开", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&quick_item, &open_item, &quit_item])?;

            let mut tray = TrayIconBuilder::with_id("main-tray")
                .tooltip("拾光记账")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quick-add" => quick_add(app),
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray = tray.icon(icon);
            }
            tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if app.state::<CloseToTray>().0.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("拾光记账桌面端启动失败");
}
