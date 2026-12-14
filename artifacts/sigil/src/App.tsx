import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MotionConfig } from "framer-motion";
import { lazy, Suspense } from "react";

import { Layout } from "@/components/layout/Layout";
import ScannerPage from "@/pages/home";
import MonitorCommandPage from "@/pages/monitor-command";
import { monitorHomeEnabled } from "@/lib/monitor-flags";
import HistoryPage from "@/pages/history";
import AnalysisPage from "@/pages/analysis";
import SimulatePage from "@/pages/simulate";
import ExtensionPage from "@/pages/extension";
import ApprovalsPage from "@/pages/approvals";
import WatchlistPage from "@/pages/watchlist";
import WalletMonitorPage from "@/pages/wallet-monitor";
import SolanaMonitorPage from "@/pages/solana-monitor";
import SitesPage from "@/pages/sites";
import OnboardingPage from "@/pages/onboarding";
import { CookiePage, ImpressumPage, PrivacyPage, TermsPage } from "@/pages/legal";
import NotFound from "@/pages/not-found";

const CloudSettingsPage = import.meta.env.VITE_SIGIL_STAGING_CLOUD === 'true'
  ? lazy(() => import('@/pages/cloud-settings'))
  : null;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    }
  }
});

function Router() {
  return (
    <Switch>
      <Route path="/" component={monitorHomeEnabled ? MonitorCommandPage : ScannerPage} />
      <Route path="/scan" component={ScannerPage} />
      <Route path="/approvals" component={ApprovalsPage} />
      <Route path="/monitor" component={WalletMonitorPage} />
      <Route path="/solana" component={SolanaMonitorPage} />
      <Route path="/watchlist" component={WatchlistPage} />
      {CloudSettingsPage && <Route path="/settings/cloud"><Suspense fallback={<p role="status">Loading settings...</p>}><CloudSettingsPage /></Suspense></Route>}
      <Route path="/sites" component={SitesPage} />
      <Route path="/simulate" component={SimulatePage} />
      <Route path="/history" component={HistoryPage} />
      <Route path="/analysis/:id" component={AnalysisPage} />
      <Route path="/extension" component={ExtensionPage} />
      <Route path="/onboarding" component={OnboardingPage} />
      <Route path="/impressum" component={ImpressumPage} />
      <Route path="/privacy" component={PrivacyPage} />
      <Route path="/terms" component={TermsPage} />
      <Route path="/cookies" component={CookiePage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Layout>
            <Router />
          </Layout>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
      </MotionConfig>
    </QueryClientProvider>
  );
}

export default App;
