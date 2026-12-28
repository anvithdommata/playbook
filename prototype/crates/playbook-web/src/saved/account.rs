//! Account security: email verification, password changes and authenticator setup.

use serde_json::Value;
use wasm_bindgen_futures::spawn_local;
use web_sys::HtmlFormElement;

use crate::api::{api_get, api_post, by_id, ApiError};

use super::engine::show_message;
use super::util::*;

/// What the server says about this account's authenticator.
enum Mfa {
    /// The server has no encryption key, so nobody can enrol.
    Unavailable,
    Off,
    On,
}

impl Mfa {
    fn from_status(status: &Value) -> Self {
        match (status.has("enabled"), status.has("configured")) {
            (true, _) => Self::On,
            (false, true) => Self::Off,
            (false, false) => Self::Unavailable,
        }
    }
}

fn input(label: &str, name: &str, kind: &str) -> String {
    let extra = when(kind == "password", r#"minlength="8" maxlength="128" autocomplete="new-password""#);
    field(label, name, kind, &extra)
}

pub fn signed_out(email_delivery: bool) -> String {
    let off = when(!email_delivery, "disabled");
    let requests = each(
        &[("request-verification", "Request verification code"), ("request-reset", "Request password reset")],
        |(action, title)| {
            format!(
                r#"<form data-security="{action}"><h3>{title}</h3>{}<button class="button" {off}>{title}</button></form>"#,
                input("Email", "email", "email")
            )
        },
    );
    format!(
        r#"<section class="platform-card"><h2>Email verification and recovery</h2><p>{}</p><div class="platform-columns">{requests}<form data-security="verify-email"><h3>Verify email</h3>{}<button class="button">Verify</button></form><form data-security="reset-password"><h3>Reset password</h3>{}{}<label>Authenticator code, if enabled<input name="code" type="text"></label><button class="button">Reset password and revoke sessions</button></form></div></section>"#,
        if email_delivery {
            "Email delivery is configured. Codes expire after 30 minutes and can be used once."
        } else {
            "Email delivery is not connected. These forms remain unavailable until a delivery service is configured."
        },
        input("Email verification code", "token", "text"),
        input("Password reset code", "token", "text"),
        input("New password", "password", "password"),
    )
}

pub async fn signed_in() -> Result<String, ApiError> {
    let status = api_get("/auth/mfa/status").await?;
    let mfa = Mfa::from_status(&status);
    let password = input("Current password", "currentPassword", "password");
    let code = input("Authenticator code", "code", "text");
    let setup = match mfa {
        Mfa::On => format!(
            r#"<form data-security="mfa/disable">{password}{}<button class="button">Disable MFA and revoke sessions</button></form>"#,
            input("Fresh authenticator code", "code", "text")
        ),
        Mfa::Off | Mfa::Unavailable => {
            let off = when(matches!(mfa, Mfa::Unavailable), "disabled");
            format!(
                r#"<form data-security="mfa/start"><h3>Set up authenticator</h3>{password}<button class="button" {off}>Generate authenticator setup</button></form><div id="mfa-setup" role="status"></div><form data-security="mfa/enable">{password}{code}<button class="button" {off}>Confirm and enable MFA</button></form>"#
            )
        }
    };
    let on = matches!(mfa, Mfa::On);
    Ok(format!(
        r#"<section class="platform-card"><h2>Account security</h2><p>Authenticator MFA: {}. {}</p><form data-security="change-password">{password}{}{}<button class="button">Change password and revoke all sessions</button></form>
 {setup}<p>Setup keys appear only here and are not stored in browser storage. MFA changes sign out every session. Keep your authenticator backed up; self-service lost-authenticator recovery is not connected.</p></section>"#,
        if on { "Enabled" } else { "Not enabled" },
        when(!status.has("configured"), "A server-side encryption key must be configured before enrollment."),
        input("New password", "password", "password"),
        when(on, code)
    ))
}

pub fn on_submit(form: &HtmlFormElement) -> bool {
    let action = data(form, "security");
    if action.is_empty() {
        return false;
    }
    let (body, busy, form) = (form_values(form), Busy::form(form), form.clone());
    spawn_local(async move {
        let _busy = busy;
        let reply = match api_post(&format!("/auth/{action}"), &body).await {
            Ok(reply) => reply,
            Err(e) if form.is_connected() => return show_message(&e.message),
            Err(_) => return,
        };
        if !form.is_connected(){return;}
        form.reset();
        if action == "mfa/start" {
            // The key belongs to this form; it is not shown on a page opened since.
            if let Some(root) = by_id("mfa-setup").filter(|_| form.is_connected()) {
                root.set_inner_html(&format!(
                    "<p>Enter this key manually in your authenticator, then confirm a code below. Do not share it.</p><p><code>{}</code></p><p>Authenticator URI: <code>{}</code></p>",
                    reply.e("secret"),
                    reply.e("uri")
                ));
            }
            return;
        }
        emit("gridiron:render");
        sleep(100).await;
        let message = reply.s("message");
        show_message(if message.is_empty() { "Account security updated." } else { &message });
    });
    true
}
