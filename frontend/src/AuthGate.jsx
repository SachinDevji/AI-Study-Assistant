import { useEffect, useState } from "react";
import { BookOpen, Eye, EyeOff, Loader2 } from "lucide-react";
import StudyApp from "./App";
import { API_BASE } from "./api";

const SESSION_KEY = "ai_study_assistant_session";

export default function AuthGate() {
  const [session, setSession] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
  });
  const [checking, setChecking] = useState(!!session);
  const [register, setRegister] = useState(false);
  const [resetMode, setResetMode] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [enteredCode, setEnteredCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const token = session?.token;

  useEffect(() => {
    if (!token) return;
    fetch(`${API_BASE}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => { if (!res.ok) throw new Error(); return res.json(); })
      .then((user) => setSession((current) => current ? { ...current, user } : null))
      .catch(() => { sessionStorage.removeItem(SESSION_KEY); setSession(null); })
      .finally(() => setChecking(false));
  }, [token]);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const endpoint = resetMode ? "reset-password" : register ? "register" : "login";
      const response = await fetch(`${API_BASE}/auth/${endpoint}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resetMode ? { username, recovery_code: enteredCode, new_password: password } : { username, password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Sign in failed.");
      if (resetMode) {
        setRecoveryCode(data.recovery_code);
        setResetMode(false);
        setEnteredCode("");
        setPassword("");
      } else {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token: data.token, user: data.user }));
        setSession({ token: data.token, user: data.user });
        if (data.recovery_code) setRecoveryCode(data.recovery_code);
      }
    } catch (err) { setError(err.message || "Cannot reach the backend."); }
    finally { setBusy(false); }
  };

  const signOut = async () => {
    await fetch(`${API_BASE}/auth/logout`, { method: "POST", headers: { Authorization: `Bearer ${session.token}` } }).catch(() => {});
    sessionStorage.removeItem(SESSION_KEY);
    setSession(null);
    setPassword("");
  };

  const generateRecoveryCode = async () => {
    setError("");
    try {
      const response = await fetch(`${API_BASE}/auth/recovery-code`, { method: "POST", headers: { Authorization: `Bearer ${session.token}` } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Could not generate recovery code.");
      setRecoveryCode(data.recovery_code);
    } catch (err) { setError(err.message); }
  };

  if (checking) return <div className="h-screen bg-slate-950 text-slate-300 grid place-items-center"><Loader2 className="animate-spin" /></div>;
  if (recoveryCode) return <div className="h-screen overflow-y-auto bg-slate-950 text-slate-100 flex justify-center p-4"><div className="w-full max-w-md h-fit my-auto rounded-2xl border border-indigo-700 bg-slate-900 p-8 space-y-5 shadow-xl">
    <h1 className="text-xl font-semibold">Save your recovery code</h1>
    <p className="text-sm text-slate-300">This code can reset your password without email. Store it somewhere safe. It is shown only now, and using it to reset your password will replace it with a new code.</p>
    <div className="rounded-xl bg-slate-950 border border-slate-700 p-4 text-center font-mono text-sm tracking-wide break-all select-all">{recoveryCode}</div>
    <button type="button" onClick={() => navigator.clipboard?.writeText(recoveryCode)} className="w-full rounded-xl border border-slate-700 py-2 text-sm hover:bg-slate-800">Copy code</button>
    <button type="button" onClick={() => setRecoveryCode("")} className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 py-3 font-medium">I saved my code</button>
  </div></div>;
  if (session) return <><StudyApp key={session.user.id} session={session} onSignOut={signOut} onGenerateRecoveryCode={generateRecoveryCode} />{error && <div role="alert" className="fixed bottom-4 right-4 rounded-lg bg-rose-950 border border-rose-700 p-3 text-sm text-rose-200">{error}</div>}</>;

  return <div className="h-screen overflow-y-auto bg-slate-950 text-slate-100 flex justify-center p-4">
    <form onSubmit={submit} className="w-full max-w-sm h-fit my-auto rounded-2xl border border-slate-800 bg-slate-900 p-8 shadow-xl space-y-5">
      <div className="flex items-center gap-3 text-indigo-400"><BookOpen /><span className="text-xl font-semibold">Local AI Tutor</span></div>
      <div><h1 className="text-2xl font-semibold">{resetMode ? "Reset password" : register ? "Create account" : "Welcome back"}</h1><p className="text-sm text-slate-400 mt-1">{resetMode ? "Enter the recovery code shown when you created your account and saved separately." : register ? "Create an account to save your study workspace." : "Sign in to your study workspace."}</p></div>
      <label className="block text-sm">{register ? "Email" : "Email or username"}<input type={register ? "email" : "text"} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required className="mt-2 w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 outline-none focus:border-indigo-500" /></label>
      {resetMode && <label className="block text-sm">Recovery code<input value={enteredCode} onChange={(e) => setEnteredCode(e.target.value)} required autoComplete="off" className="mt-2 w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 outline-none focus:border-indigo-500" /></label>}
      {resetMode && <p className="text-xs leading-relaxed text-slate-400">Already signed in elsewhere? Open that session and select <strong className="text-slate-300">Generate a new recovery code</strong> in the sidebar. Accounts created before recovery codes were added need to do this once. If you cannot sign in and did not save a code, this app cannot reset the account without an administrator.</p>}
      <div className="text-sm">
        <label htmlFor="account-password">{resetMode ? "New password" : "Password"}</label>
        <div className="relative mt-2">
          <input id="account-password" type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={register || resetMode ? "new-password" : "current-password"} required minLength={register || resetMode ? 8 : 1} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 pr-12 outline-none focus:border-indigo-500" />
          <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} className="absolute inset-y-0 right-3 flex items-center text-slate-400 hover:text-slate-100">
            {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
          </button>
        </div>
      </div>
      {(register || resetMode) && <p className="text-xs text-slate-400">Use at least 8 characters. Underscores are not allowed.</p>}
      {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
      <button disabled={busy} className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 py-3 font-medium">{busy ? "Please wait..." : resetMode ? "Reset password" : register ? "Create account" : "Sign in"}</button>
      {(resetMode || register) && <button type="button" onClick={() => { setRegister(false); setResetMode(false); setError(""); }} className="w-full text-sm text-indigo-300 hover:text-indigo-200">Back to sign in</button>}
      {!register && !resetMode && <button type="button" onClick={() => { setResetMode(true); setError(""); }} className="w-full text-sm text-indigo-300 hover:text-indigo-200">Forgot password?</button>}
      {!register && !resetMode && <button type="button" onClick={() => { setRegister(true); setError(""); }} className="w-full text-sm text-indigo-300 hover:text-indigo-200">New here? Create an account</button>}
    </form>
  </div>;
}
