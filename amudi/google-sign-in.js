const status = document.getElementById("status");
const continueButton = document.getElementById("continue");
const opener = window.opener;
let challenge = "";
let publicKey = null;
let authSdk = null;
let auth = null;
let readyInterval = 0;

const config = {
  apiKey: "AIzaSyD2MTzJMz8jA9PVTFfHdRtUifQZjX7NwCs",
  authDomain: "amudi-74641.firebaseapp.com",
  projectId: "amudi-74641",
  appId: "1:470529646580:web:025cac7af136c3237c63a1",
};

function bytesToBase64(bytes) {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
}

function send(message) {
  // A file URL has no usable target origin. The credential is encrypted to an
  // unextractable private key held only by the initiating Amudi file tab.
  opener?.postMessage(message, "*");
}

function fail(message) {
  status.textContent = message;
  continueButton.disabled = true;
  if (challenge) send({ type: "amudi-file-google-error", challenge });
}

if (window.top !== window || !opener) fail("Return to Amudi and start sign-in from its account button.");
else {
  const ready = () => send({ type: "amudi-file-google-ready" });
  ready();
  readyInterval = window.setInterval(ready, 1000);
}

window.addEventListener("message", async event => {
  if (window.top !== window || !opener) return;
  if (event.source !== opener || event.origin !== "null") return;
  const message = event.data;
  if (!message || typeof message !== "object") return;
  if (message.type === "amudi-file-google-complete" && message.challenge === challenge) {
    try { if (auth) await authSdk.signOut(auth); } catch {}
    window.close();
    return;
  }
  if (message.type !== "amudi-file-google-init" || challenge) return;
  if (!/^[0-9a-f]{48}$/.test(message.challenge) || message.publicJwk?.kty !== "RSA") return;
  try {
    // A sandboxed child frame can also have an opaque origin. Only a top-level
    // file window may begin this flow.
    if (opener.top !== opener) return;
    publicKey = await crypto.subtle.importKey("jwk", message.publicJwk,
      { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
    challenge = message.challenge;
    window.clearInterval(readyInterval);
    const [appSdk, sdk] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js"),
    ]);
    authSdk = sdk;
    auth = sdk.getAuth(appSdk.initializeApp(config));
    await sdk.setPersistence(auth, sdk.inMemoryPersistence);
    continueButton.disabled = false;
    status.textContent = "Choose Continue with Google to select your account.";
  } catch {
    fail("Amudi could not prepare Google sign-in. Close this window and try again.");
  }
});

continueButton.addEventListener("click", async () => {
  if (!auth || !publicKey || !challenge) return;
  continueButton.disabled = true;
  status.textContent = "Waiting for Google…";
  try {
    const provider = new authSdk.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const result = await authSdk.signInWithPopup(auth, provider);
    const googleCredential = authSdk.GoogleAuthProvider.credentialFromResult(result);
    const credential = {
      idToken: googleCredential?.idToken || "",
      accessToken: googleCredential?.accessToken || "",
    };
    if ((!credential.idToken && !credential.accessToken)
      || credential.idToken.length > 16000 || credential.accessToken.length > 16000) {
      throw new Error("No Google credential.");
    }
    const rawKey = crypto.getRandomValues(new Uint8Array(32));
    const aesKey = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv,
      additionalData: new TextEncoder().encode(challenge) }, aesKey,
      new TextEncoder().encode(JSON.stringify(credential)));
    const wrappedKey = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, rawKey);
    send({ type: "amudi-file-google-result", challenge,
      wrappedKey: bytesToBase64(new Uint8Array(wrappedKey)),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ciphertext)) });
    status.textContent = "Finishing sign-in in your Amudi file…";
  } catch (error) {
    console.warn("Amudi Google sign-in failed", String(error?.code || error?.name || "unknown"));
    if (error?.code === "auth/popup-closed-by-user" || error?.code === "auth/cancelled-popup-request") {
      status.textContent = "Google account selection was cancelled. Choose Continue with Google to try again.";
      continueButton.disabled = false;
      return;
    }
    fail("Google sign-in did not finish. Close this window and try again from Amudi.");
  }
});
