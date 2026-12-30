# Desktop sign-in with Fyso Business · #283

A person returning to a managed environment should be able to use Google in the system browser and return to the signed-in panel. This change targets the existing Desktop sign-in flow. It does not change the identity provider, publish a release or migrate any session.

## Reproduction on `ad053e3`

On macOS arm64, Electron 45.4.1 ran the original `PanelWindows` class with a fresh profile for each case. A local managed gateway served the sign-in form after a simulated session expiry. The form targets follow [the Biz extension](https://github.com/fyso-dev/fyso-ext-biz/blob/55b779d0b7c31697f1a102e69225f7b2f0d83637/extensions/biz/profile-session.cjs#L106-L127). A recorder intercepted `shell.openExternal` and simulated the loopback response. Both the gateway and identity pages used local fixtures.

| Form query on `POST /api/ext/biz/profile/login` | Browser requests | Result in Desktop |
|---|---:|---|
| None | 1 | The callback completed and the panel reopened. |
| `return_to=%2Fwork` | 0 | The login page loaded inside Desktop. |
| `consent=1` | 0 | The login page loaded inside Desktop. |
| Both parameters | 0 | The login page loaded inside Desktop. |

The plain action triggered `POST /api/ext/biz/profile/handoff` and `GET /extensions/biz/oauth/callback`, both HTTP 200. The other three actions followed two HTTP 303 redirects to `/oauth/authorize` and `/login` inside the panel. The final login page returned HTTP 200. No renderer console errors were observed.

<details>
<summary>See the two local Electron captures before the fix</summary>

![Local managed sign-in page before the click](before.png)

The expired-session fixture offered a button to continue to Fyso Business.

![Test identity page inside the embedded panel](embedded.png)

Submitting the form with `return_to` left the fixture's identity page inside the panel. The browser recorder received no call.

</details>

## Acceptance

- Exercise the managed sign-in forms, including a return destination and a renewed consent request. Preserve their meaning and the existing browser handoff.
- Check the ordinary sign-in and the session restored after the callback. Check cancellation and untrusted destinations.
- In a test environment, sign out of Biz in the browser, open the managed environment and choose Google. Confirm that the system browser handles sign-in and Desktop returns to the intended account and environment.

## Fix

Desktop now carries every form of the sign-in page (with `return_to`, `consent=1` or switch-account) to the system browser. It also holds the redirect the page makes by itself in a managed environment, which loaded the Biz login inside the window without any click. `tests/auth-mode-desktop-window.test.cjs` covers this with the real `PanelWindows` in Electron, a real gateway and a fake Biz. The captures above are from before the fix.

## Limits

The local captures establish how an embedded login is reached. They do not establish which query the reporter used or what happened inside Google's widget. A real Google account was not used for the baseline.
