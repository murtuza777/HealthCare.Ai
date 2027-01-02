import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { rememberEmail } from "../lib/pending-email";
import { needsRealMailboxAddress } from "../../shared/auth";
import { authClient, useSession } from "../lib/auth-client";
import { derivePasswordKey } from "../lib/password";
import { AuthLayout, authErrorMessage, Divider, GoogleButton, PasswordInput, realEmailMessage, safeNext, useAuthConfig } from "../lib/auth-ui";
import { Turnstile } from "../components/Turnstile";
import { buttonClass, inputClass } from "../components/Shell";

export function Login() {
  const { data: session, isPending } = useSession();
  const config = useAuthConfig();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [error, setError] = useState<string | null>(params.get("error") === "google" ? "Google sign-in didn't complete. Please try again." : null);
  const [busy, setBusy] = useState<false | "securing" | "signing-in">(false);

  if (!isPending && session) return <Navigate to={next} replace />;
  const needsCaptcha = Boolean(config.data?.turnstileSiteKey);

  async function submit(e: FormEvent) {
    e.preventDefault();
    // Checked here rather than by the browser, so the message is on the page and not only in a tooltip.
    const address = email.trim();
    if (!address) return setError("Enter your email address.");
    if (!/^[^\s@]+@[^\s@]+$/.test(address)) return setError("Enter a valid email address, like name@example.com.");
    if (config.data?.mailboxProofRequired && needsRealMailboxAddress(address)) return setError(realEmailMessage);
    if (!password) return setError("Enter your password.");
    if (needsCaptcha && !captcha) return setError("Please complete the security check.");
    setError(null);
    setBusy("securing");
    const key = await derivePasswordKey(email, password);
    setBusy("signing-in");
    const { error } = await authClient.signIn.email(
      { email: email.trim(), password: key },
      { headers: captcha ? { "x-captcha-response": captcha } : {} },
    );
    setBusy(false);
    if (!error) return navigate(next, { replace: true });
    setCaptchaReset((n) => n + 1); // tokens are single-use
    if (error.code === "EMAIL_NOT_VERIFIED") {
      // Email not verified yet: a fresh code is sent on sign-in attempts.
      rememberEmail(email);
      return navigate(`/verify-email?next=${encodeURIComponent(next)}`);
    }
    setError(authErrorMessage(error));
  }

  // Arriving from a caretaker invitation link: say so, or a new caretaker sees only "Welcome back".
  const invited = next.startsWith("/app/care/accept/");

  return (
    <AuthLayout
      title={invited ? "You've been invited" : "Sign in"}
      subtitle={invited ? "Someone has invited you to follow their health. Sign in to accept, or create an account with the email address the invitation was sent to." : "Welcome back."}
      footer={
        <>
          New to Healthcare.AI?{" "}
          <Link to={`/signup${next !== "/app" ? `?next=${encodeURIComponent(next)}` : ""}`} className="font-[540] text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink">
            Create an account
          </Link>
        </>
      }
    >
      {config.data?.google && (
        <>
          <GoogleButton next={next} />
          <Divider />
        </>
      )}
      <form onSubmit={submit} noValidate className="space-y-4">
        {params.get("reset") === "1" && <p className="text-sm text-status-normal">Password updated. Sign in with your new password.</p>}
        <label className="block text-sm font-[540] text-ink">
          Email
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={`mt-1.5 ${inputClass}`} />
        </label>
        <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
        <div className="text-right text-sm">
          <Link to="/forgot-password" onClick={() => email && rememberEmail(email)} className="font-[540] text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink">
            Forgot password?
          </Link>
        </div>
        <Turnstile siteKey={config.data?.turnstileSiteKey ?? null} onToken={setCaptcha} resetKey={captchaReset} />
        <button type="submit" disabled={Boolean(busy)} className={`w-full ${buttonClass}`}>
          {busy === "securing" ? "Securing…" : busy === "signing-in" ? "Signing in…" : "Sign in"}
        </button>
        {error && (
          <p role="alert" className="text-sm font-[540] text-danger">
            {error}
          </p>
        )}
      </form>
    </AuthLayout>
  );
}
