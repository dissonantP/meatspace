import type { ReactNode } from "react";
import { Logo } from "../Logo";
import { Wordmark } from "../Wordmark";
import "./auth.css";

/** The login and first-run screens: the wordmark over what they ask for, centred on the page. */
export function AuthPage({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className={wide ? "ms ms-auth wide" : "ms ms-auth"}>
      <div className="ms-auth-box">
        <Logo />
        <h1>
          <Wordmark className="ms-wordmark" />
        </h1>
        {children}
      </div>
    </main>
  );
}
