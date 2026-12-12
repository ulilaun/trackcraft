import { Fragment } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { DemoBanner } from "../components/DemoBanner";
import { FlashProvider } from "../components/Flash";
import { Header } from "../components/Header";
import { ModuleRoute } from "../components/ModuleRoute";
import { useApplyLocale, useLocale } from "../hooks/useLocale";
import { useApplyTheme } from "../hooks/useTheme";
import { BackupPage } from "../pages/backup/BackupPage";
import { ImportPage } from "../pages/import/ImportPage";
import { ActivityDetailPage } from "../pages/activities/ActivityDetailPage";
import { ActivityComparePage } from "../pages/activities/ActivityComparePage";
import { ActivityListPage } from "../pages/activities/ActivityListPage";
import { DashboardPage } from "../pages/dashboard/DashboardPage";
import { SegmentDetailPage } from "../pages/segments/SegmentDetailPage";
import { SegmentListPage } from "../pages/segments/SegmentListPage";
import { SettingsPage } from "../pages/settings/SettingsPage";
import { AccountPage } from "../pages/account/AccountPage";
import { FormPage } from "../pages/form/FormPage";
import { HealthPage } from "../pages/health/HealthPage";
import { PlanPage } from "../pages/plan/PlanPage";
import { StatisticsPage } from "../pages/statistics/StatisticsPage";

// Cache nur im Arbeitsspeicher, keine Persistenz (RFC-0006, RFC-0011).
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });

export function App() {
  useApplyTheme();
  useApplyLocale();
  // Texte, Formate und Einheiten werden beim Rendern gelesen: nach einem Wechsel die Oberfläche neu aufbauen
  const { language, format, units } = useLocale();
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <FlashProvider>
          <Fragment key={`${language}-${format}-${units}`}>
            <DemoBanner />
            <Header />
            <main className="mx-auto max-w-[1400px] p-4">
              <Routes>
                <Route path="/" element={<DashboardPage />} />
                <Route path="/aktivitaeten" element={<ActivityListPage />} />
                <Route path="/aktivitaeten/:id" element={<ActivityDetailPage />} />
                <Route path="/aktivitaeten/:id/vergleich/:other" element={<ActivityComparePage />} />
                <Route path="/segmente" element={<SegmentListPage key="segment" kind="segment" />} />
                <Route path="/segmente/:id" element={<SegmentDetailPage />} />
                <Route path="/strecken" element={<SegmentListPage key="route" kind="route" />} />
                <Route path="/strecken/:id" element={<SegmentDetailPage />} />
                <Route path="/statistik" element={<StatisticsPage />} />
                <Route path="/form" element={<ModuleRoute module="form"><FormPage /></ModuleRoute>} />
                <Route path="/plan" element={<ModuleRoute module="plan"><PlanPage /></ModuleRoute>} />
                <Route path="/gesundheit" element={<ModuleRoute module="health"><HealthPage /></ModuleRoute>} />
                <Route path="/import" element={<ImportPage />} />
                <Route path="/daten" element={<BackupPage />} />
                {/* Alte Adressen (bis 26.11.2026): Seite Sicherung und Einstellungen → Export */}
                <Route path="/sicherung" element={<Navigate to="/daten" replace />} />
                <Route path="/einstellungen/export" element={<Navigate to="/daten" replace />} />
                {/* Alte Adresse (bis 27.11.2026): Systemseite in der Kopfzeile */}
                <Route path="/system" element={<Navigate to="/einstellungen/system" replace />} />
                <Route path="/einstellungen" element={<SettingsPage />} />
                <Route path="/einstellungen/:section" element={<SettingsPage />} />
                <Route path="/konto" element={<AccountPage />} />
                <Route path="*" element={<DashboardPage />} />
              </Routes>
            </main>
          </Fragment>
        </FlashProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
