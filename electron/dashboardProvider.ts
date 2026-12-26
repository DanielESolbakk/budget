import type { DashboardData, DashboardOverviewScope, DashboardViewContract } from "../src/app/dashboardApi.js";
import type { ReportingPeriodRule } from "../src/shared/applicationPreferences.js";

export type DashboardDataGetter = () => DashboardData;
export type DashboardViewDataGetter = (
  yearMonth: string,
  reportingPeriodRule?: ReportingPeriodRule,
  selectedPeriodStartDateIso?: string,
  scope?: DashboardOverviewScope
) => DashboardViewContract;

export interface DashboardTestOverrides {
  getData: (getData: DashboardDataGetter) => DashboardData;
  getViewData: (
    yearMonth: string,
    getViewData: DashboardViewDataGetter,
    reportingPeriodRule?: ReportingPeriodRule,
    selectedPeriodStartDateIso?: string,
    scope?: DashboardOverviewScope
  ) => Promise<DashboardViewContract>;
}

export interface DashboardProvider {
  getData: () => DashboardData;
  getViewData: (
    yearMonth: string,
    reportingPeriodRule?: ReportingPeriodRule,
    selectedPeriodStartDateIso?: string,
    scope?: DashboardOverviewScope
  ) => Promise<DashboardViewContract>;
}

export interface DashboardProviderOptions {
  getData: DashboardDataGetter;
  getViewData: DashboardViewDataGetter;
  testOverrides?: DashboardTestOverrides;
}

export function createDashboardProvider(options: DashboardProviderOptions): DashboardProvider {
  return {
    getData: () =>
      options.testOverrides === undefined
        ? options.getData()
        : options.testOverrides.getData(options.getData),
    getViewData: async (yearMonth, reportingPeriodRule, selectedPeriodStartDateIso, scope) =>
      options.testOverrides === undefined
        ? options.getViewData(yearMonth, reportingPeriodRule, selectedPeriodStartDateIso, scope)
        : options.testOverrides.getViewData(
          yearMonth,
          options.getViewData,
          reportingPeriodRule,
          selectedPeriodStartDateIso,
          scope
        ),
  };
}