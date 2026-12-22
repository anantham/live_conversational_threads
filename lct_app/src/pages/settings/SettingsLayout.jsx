import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { readSiteOwner } from "../../services/intentSignalsReview";
import PageHeader from "../../components/PageHeader";

// The Landscape's pill control, shared with the Graph's level tabs (critique 2026-11-25 issue 5).
const navLinkClassName = ({ isActive }) =>
  `inline-flex min-h-10 items-center rounded-full px-4 text-sm transition-colors ${
    isActive
      ? "bg-white font-medium text-slate-900 shadow-xs"
      : "text-slate-600 hover:text-slate-900"
  }`;

export default function SettingsLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  // Opened directly (a new tab or a typed URL), there is no earlier page to return to, so go Home.
  // The browser router keeps its position in history.state.idx, and a replace (/settings →
  // /settings/runtime) keeps it, so idx 0 means "first page in this tab". Routers without it
  // (tests' MemoryRouter) fall back to the first entry's "default" key.
  const goBack = () => {
    const idx = window.history.state?.idx;
    const canGoBack = typeof idx === "number" ? idx > 0 : location.key !== "default";
    if (canGoBack) navigate(-1); else navigate("/");
  };
  const sites = import.meta.env.VITE_SITES_MODE === "true";
  // Owner-only pages are linked only for the owner (the pages also check for themselves).
  const [owner, setOwner] = useState(false);
  useEffect(() => {
    if (!sites) return undefined;
    let live = true;
    readSiteOwner().then((value) => { if (live) setOwner(value === "owner"); });
    return () => { live = false; };
  }, [sites]);

  return (
    <div className="min-h-screen bg-[linear-gradient(180deg,#fdfdfb_0%,#f4f2ee_100%)] px-4 pb-24 pt-8 font-sans text-slate-800 sm:px-8">
      <div className="mx-auto max-w-7xl space-y-8">
        <div>
          <PageHeader title="Settings" back={{ onClick: goBack, label: "Back" }}
            description={sites ? 'Manage transcription, intelligence, and the prompts used to generate conversation maps.'
              : 'Keep runtime configuration compact, and open details only when you need them.'}
            actions={<nav aria-label="Settings pages" className="inline-flex items-center rounded-full bg-stone-200/70 p-0.5">
              <NavLink end to="/settings/runtime" className={navLinkClassName}>
                {sites ? "Providers" : "Runtime"}
              </NavLink>
              <NavLink to="/settings/prompts" className={navLinkClassName}>
                Prompts
              </NavLink>
              {sites && (
                <NavLink to="/privacy" className={navLinkClassName}>
                  Privacy
                </NavLink>
              )}
              {sites && owner && (
                <NavLink to="/intent-signals" className={navLinkClassName}>
                  Intent signals
                </NavLink>
              )}
            </nav>} />
        </div>

        <Outlet />
      </div>
    </div>
  );
}
