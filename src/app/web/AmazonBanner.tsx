// The Amazon banner on the months screen: signed out, with Sign In to Amazon; the Amazon window open,
// with what to do there and Cancel; or a notice support must look at, with its stuck panel (`children`) under it. Nothing
// while signed in. It draws what amazon-panel.ts says and decides nothing itself.

import type { ReactNode } from "react";
import type { Amazon } from "./useAmazon";

export function AmazonBanner({ amazon, children }: { amazon: Amazon; children?: ReactNode }) {
  const { view, choose } = amazon;
  return (
    <>
      {view.banner && (
        <section className="notice amazon-banner" aria-label="Amazon" role="status">
          <div className="amazon-banner__text">
            <p>{view.banner.text}</p>
            {view.banner.reason && <p className="muted-note">{view.banner.reason}</p>}
          </div>
          <button
            type="button"
            className="btn btn--secondary"
            disabled={view.banner.signIn.disabled}
            onClick={() => choose("sign-in")}
          >
            {view.banner.signIn.label}
          </button>
        </section>
      )}
      {view.signingIn && (
        <section className="notice amazon-banner" aria-label="Signing in to Amazon" role="status">
          <div className="amazon-banner__text">
            <p>{view.signingIn.text}</p>
            {view.signingIn.then && <p className="muted-note">{view.signingIn.then}</p>}
          </div>
          <button
            type="button"
            className="btn btn--secondary"
            disabled={view.signingIn.cancel.disabled}
            onClick={() => choose("cancel")}
          >
            {view.signingIn.cancel.label}
          </button>
        </section>
      )}
      {view.notice && (
        <p className="notice" role="alert">
          {view.notice}
        </p>
      )}
      {children}
    </>
  );
}
