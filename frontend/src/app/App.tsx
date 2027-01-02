import { Fragment } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { DemoBanner } from "../components/DemoBanner";
import { FlashProvider } from "../components/Flash";
import { DialogNavigation } from "../components/DialogNavigation";
import { Header } from "../components/Header";
import { ModuleRoute } from "../components/ModuleRoute";
import { PageTitle } from "../components/PageTitle";
import { ScrollToTop } from "../components/ScrollToTop";
import { useApplyLocale, useLocale } from "../hooks/useLocale";
import { useApplyTheme } from "../hooks/useTheme";
import { DataPage } from "../pages/dataflow/DataPage";
import { ActivityDetailPage } from "../pages/activities/ActivityDetailPage";
import { ActivityElevationPage, SegmentElevationPage } from "../pages/activities/ElevationProfilePage";
import { ActivityComparePage } from "../pages/activities/ActivityComparePage";
import { ActivityListPage } from "../pages/activities/ActivityListPage";
import { DashboardPage } from "../pages/dashboard/DashboardPage";
import { SegmentDetailPage } from "../pages/segments/SegmentDetailPage";
import { SegmentListPage } from "../pages/segments/SegmentListPage";
import { MapPage } from "../pages/map/MapPage";
import { SettingsPage } from "../pages/settings/SettingsPage";
import { AccountPage } from "../pages/account/AccountPage";
import { FormPage } from "../pages/form/FormPage";
import { HealthPage } from "../pages/health/HealthPage";
import { PlanPage } from "../pages/plan/PlanPage";
import { StatisticsPage } from "../pages/statistics/StatisticsPage";

// Cache nur im Arbeitsspeicher, keine Persistenz (RFC-0006, RFC-0011).
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });

/** Weiterleitung einer alten Adresse; reicht den Navigationszustand weiter (an den Import übergebene Dateien). */
function Moved({ to }: { to: string }) {
  return <Navigate to={to} replace state={useLocation().state} />;
}

/** Seite „Daten“ samt Weiterleitungen alter Adressen. */
export const dataRoutes = (
  <>
    <Route path="/daten" element={<DataPage />} />
    <Route path="/daten/:section" element={<DataPage />} />
    {/* Alte Adresse (bis #166): Import als eigene Seite */}
    <Route path="/import" element={<Moved to="/daten/abruf" />} />
    {/* Alte Adressen (bis 26.11.2026): Seite Sicherung und Einstellungen → Export */}
    <Route path="/sicherung" element={<Moved to="/daten/sicherung" />} />
    <Route path="/einstellungen/export" element={<Moved to="/daten/sicherung" />} />
  </>
);

export function App() {
  useApplyTheme();
  useApplyLocale();
  // Texte, Formate und Einheiten werden beim Rendern gelesen: nach einem Wechsel die Oberfläche neu aufbauen
  const { language, format, units } = useLocale();
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ScrollToTop />
        <DialogNavigation>
          <FlashProvider>
            <Fragment key={`${language}-${format}-${units}`}>
              <PageTitle />
              <DemoBanner />
              <Header />
              <main className="mx-auto max-w-[1400px] p-4">
                <Routes>
                  <Route path="/" element={<DashboardPage />} />
                  <Route path="/aktivitaeten" element={<ActivityListPage />} />
                  <Route path="/aktivitaeten/:id" element={<ActivityDetailPage />} />
                  <Route path="/aktivitaeten/:id/3d" element={<ActivityElevationPage />} />
                  <Route path="/aktivitaeten/:id/3d/anstieg/:nr" element={<ActivityElevationPage />} />
                  <Route path="/aktivitaeten/:id/vergleich/:other" element={<ActivityComparePage />} />
                  <Route path="/segmente" element={<SegmentListPage key="segment" kind="segment" />} />
                  <Route path="/segmente/:id" element={<SegmentDetailPage />} />
                  <Route path="/segmente/:id/3d" element={<SegmentElevationPage />} />
                  <Route path="/segmente/:id/3d/anstieg/:nr" element={<SegmentElevationPage />} />
                  <Route path="/strecken" element={<SegmentListPage key="route" kind="route" />} />
                  <Route path="/strecken/:id" element={<SegmentDetailPage />} />
                  <Route path="/strecken/:id/3d" element={<SegmentElevationPage />} />
                  <Route path="/strecken/:id/3d/anstieg/:nr" element={<SegmentElevationPage />} />
                  <Route path="/karte" element={<MapPage />} />
                  <Route path="/statistik" element={<StatisticsPage />} />
                  <Route path="/form" element={<ModuleRoute module="form"><FormPage /></ModuleRoute>} />
                  <Route path="/plan" element={<ModuleRoute module="plan"><PlanPage /></ModuleRoute>} />
                  <Route path="/gesundheit" element={<ModuleRoute module="health"><HealthPage /></ModuleRoute>} />
                  {dataRoutes}
                  {/* Alte Adresse (bis 27.11.2026): Systemseite in der Kopfzeile */}
                  <Route path="/system" element={<Navigate to="/einstellungen/system" replace />} />
                  {/* Alte Adresse (bis #166): Einstellungen → Synchronisierung */}
                  <Route path="/einstellungen/synchronisierung" element={<Moved to="/einstellungen/quellen" />} />
                  <Route path="/einstellungen" element={<SettingsPage />} />
                  <Route path="/einstellungen/:section" element={<SettingsPage />} />
                  <Route path="/konto" element={<AccountPage />} />
                  <Route path="*" element={<DashboardPage />} />
                </Routes>
              </main>
            </Fragment>
          </FlashProvider>
        </DialogNavigation>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
