#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
#[path = "desk_macos.rs"]
mod desk;
#[cfg(windows)]
mod desk;
mod habit;
mod net;
mod way;

use std::{fs::File, path::PathBuf};

use net::Net;
use tauri::{ipc::Channel, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::Mutex;

type Shared = Mutex<Option<Net>>;

#[tauri::command]
async fn go(net: State<'_, Shared>, code: String, far: Option<String>, friend: Option<String>, page: Channel<String>) -> Result<(), String> {
    let mut slot = net.lock().await;
    if let Some(old) = slot.take() {
        old.stop().await;
    }
    *slot = Some(Net::start(&code, far.as_deref(), friend.as_deref(), page).await?);
    Ok(())
}

#[tauri::command]
async fn say(net: State<'_, Shared>, text: String, peer_id: String) -> Result<(), ()> {
    if let Some(n) = net.lock().await.as_ref() {
        return n.send(text, &peer_id).await;
    }
    Err(())
}

fn own_folder(base: PathBuf) -> (PathBuf, Option<File>) {
    for n in 1..=8 {
        let dir = base.join(format!("user{n}"));
        if std::fs::create_dir_all(&dir).is_err() {
            continue;
        }
        if let Ok(f) = File::create(dir.join("in-use")) {
            if f.try_lock().is_ok() {
                return (dir, Some(f));
            }
        }
    }
    (base, None)
}

#[cfg(windows)]
fn missing_webview() {
    use windows::{core::w, Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_OK}};
    unsafe {
        MessageBoxW(
            None,
            w!("这台电脑缺少 WebView2 组件，DuoCats 双猫无法打开。\n\n请前往微软网站搜索“WebView2 Runtime”，安装后再打开。"),
            w!("DuoCats 双猫"),
            MB_OK | MB_ICONINFORMATION,
        );
    }
}

fn main() {
    #[cfg(windows)]
    if tauri::webview_version().is_err() {
        return missing_webview();
    }
    let has = |name: &str| std::env::args().any(|a| a == name);
    let aside = cfg!(windows) && has("--aside");
    let separate = has("--new");
    if !aside && !separate && desk::already_running() {
        return;
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(desk::mend);
    builder
        .manage::<Shared>(Mutex::new(None))
        .invoke_handler(tauri::generate_handler![go, say, desk::desk, desk::feel, desk::mode, desk::focus, desk::tip, desk::roam, desk::cursor, desk::quit])
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let (_dir, lock) = own_folder(app.path().app_local_data_dir()?);
            app.manage(lock);
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("DuoCats 双猫")
                .initialization_script(if cfg!(target_os = "macos") {
                    "window.__DESK__ = true; window.__MAC__ = true;"
                } else {
                    "window.__DESK__ = true;"
                })
                .on_navigation(|to| {
                    #[cfg(target_os = "macos")]
                    {
                        return to.scheme() == "tauri" && to.host_str() == Some("localhost");
                    }
                    #[cfg(windows)]
                    {
                        return matches!(to.scheme(), "http" | "https") && to.host_str() == Some("tauri.localhost");
                    }
                    #[cfg(not(any(target_os = "macos", windows)))]
                    {
                        false
                    }
                })
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .resizable(false)
                .always_on_top(!aside)
                .skip_taskbar(true)
                .focused(false)
                .focusable(false)
                .position(-6000.0, 100.0)
                .inner_size(1707.0, 912.0);
            #[cfg(target_os = "macos")]
            {
                builder = builder.accept_first_mouse(true).visible(false).incognito(separate);
            }
            #[cfg(windows)]
            {
                builder = builder.data_directory(_dir).additional_browser_args(
                    "--disable-features=msWebOOUI,msPdfOOUI,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --ignore-gpu-blocklist --enable-unsafe-swiftshader --autoplay-policy=no-user-gesture-required",
                );
            }
            let w = builder.build()?;
            desk::start(app.handle(), &w, aside)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the window could not be opened")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                desk::call();
            }
            if let tauri::RunEvent::Exit = event {
                tauri::async_runtime::block_on(async {
                    if let Some(n) = app.state::<Shared>().lock().await.take() {
                        n.stop().await;
                    }
                });
            }
        });
}
