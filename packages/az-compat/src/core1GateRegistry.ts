import type { GateOption } from '@er-agent/protocol'

/**
 * Typed, checked-in projection of the AZ Core 1 interaction gate registry.
 * Storage paths and source prose remain in the AZ repository; this projection
 * is the only registry surface allowed to reach the browser or runtime.
 */
export type AzCore1GateDefinition = {
  gate_id:
  | 'CORE1_POP_DENOM'
  | 'CORE1_ANALYTE_SCOPE'
  | 'CORE1_ENDPOINT_SOURCE'
  | 'CORE1_DOSE_NORMALIZATION'
  owner: string
  blocking_scope: string
  prompt: string
  recommendation: string
  why_it_matters: string
  evidence: readonly string[]
  options: readonly GateOption[]
}

const option = (
  option_id: string,
  label: string,
  description: string,
  decision: GateOption['decision'] = 'approved',
): GateOption => ({ option_id, label, description, decision })

export const azCore1GateRegistry: readonly AzCore1GateDefinition[] = [
  {
    gate_id: 'CORE1_POP_DENOM',
    owner: 'CP_statistics',
    blocking_scope: 'Core 2-5 handoff',
    prompt: 'Which analysis population should be used for exposure-linked ER analysis?',
    recommendation: 'Use the modeled exposure-evaluable population with posthoc AUC1 available (n=67).',
    why_it_matters: 'The choice sets the denominator for exposure-linked plots, rates, and model N.',
    evidence: ['subject_index.csv', 'population_dose_summary.csv', 'missing_flag_report.csv'],
    options: [
      option('modeled_exposure_evaluable', 'A. Modeled exposure-evaluable population (n=67)', 'Use subjects with modeled exposure and posthoc AUC1 available.'),
      option('pk_evaluable', 'B. PK-evaluable population (n=68)', 'Use subjects with PKFL=Y.'),
      option('safety_treated', 'C. Safety/treated population (n=69)', 'Use subjects with SAFFL=Y.'),
      option('analysis_specific', 'D. Different populations by analysis type', 'Use a declared population per analysis family and document each denominator.'),
      option('custom_population', 'E. Other population rule', 'Provide a custom SAP or population filter in the review rationale.'),
    ],
  },
  {
    gate_id: 'CORE1_ANALYTE_SCOPE',
    owner: 'CP_pharmacometrics',
    blocking_scope: 'Core 2-3 governed output',
    prompt: 'Which exposure analytes should be used for this ER analysis?',
    recommendation: 'Use CompoundX ADC AUC1 and Payload AUCDXD1 separately and exclude CompoundY.',
    why_it_matters: 'The choice controls PK plots, exposure metrics, and exposure axes.',
    evidence: ['analyte_inventory.csv', 'pk_concentration_records.csv', 'assumption_register.csv'],
    options: [
      option('compoundx_adc_payload', 'A. CompoundX ADC and Payload separately', 'Use the current implementation and reference units; exclude CompoundY.'),
      option('compoundx_all_analytes', 'B. All CompoundX analytes separately', 'Include each CompoundX analyte with an explicit unit strategy.'),
      option('compoundx_main_compoundy_covariate', 'C. CompoundX main, CompoundY separate/covariate', 'Keep CompoundX primary and analyze CompoundY separately or as a covariate.'),
      option('custom_analyte_scope', 'D. Other analyte or unit rule', 'Provide a custom PARAMCD or unit definition in the review rationale.'),
    ],
  },
  {
    gate_id: 'CORE1_ENDPOINT_SOURCE',
    owner: 'CP_statistics_medical',
    blocking_scope: 'Core 4-5 formal use',
    prompt: 'Which subject-level ILD endpoint definition should be used?',
    recommendation: 'Keep AE_ILD and ADJU_ILD visible, with one primary and one sensitivity endpoint.',
    why_it_matters: 'The choice controls ILD overlays, ER question pairs, and time-to-event analyses.',
    evidence: ['endpoint_inventory.csv', 'response_records.csv', 'safety_events.csv', 'tte_records.csv'],
    options: [
      option('ae_ild', 'A. AE_ILD from the MedDRA preferred-term list', 'Use the configured AE ILD term list.'),
      option('adju_ild', 'B. ADJU_ILD from medical adjudication', 'Use the adjudicated ILD endpoint.'),
      option('both_primary_sensitivity', 'C. Both, with primary and sensitivity labels', 'Keep both definitions visible and label their intended use.'),
      option('adju_grade_three', 'D. ADJU Grade >=3 only', 'Restrict the endpoint to adjudicated Grade 3 or higher ILD.'),
      option('custom_endpoint', 'E. Other endpoint definition', 'Provide the SAP or medical definition in the review rationale.'),
    ],
  },
  {
    gate_id: 'CORE1_DOSE_NORMALIZATION',
    owner: 'CP_pharmacometrics',
    blocking_scope: 'dose-normalized output',
    prompt: 'Should pooled PK concentration-time profiles be dose-normalized?',
    recommendation: 'Do not dose-normalize unless dose proportionality or a normalization rule is confirmed.',
    why_it_matters: 'Normalization changes how pooled PK profiles and dose comparisons are interpreted.',
    evidence: ['dose_normalization_gate.csv', 'dose_inventory.csv', 'pipeline_status.csv'],
    options: [
      option('raw_by_dose', 'A. No dose normalization', 'Show raw concentration by cohort and dose.'),
      option('dose_normalized', 'B. Dose-normalize for proportionality', 'Use dose-normalized concentration to evaluate dose proportionality.'),
      option('raw_and_normalized', 'C. Generate raw and normalized views', 'Keep both views and label the normalization assumptions.'),
      option('custom_normalization', 'D. Other normalization (mg/kg or BSA)', 'Provide the normalization variable and rule in the review rationale.'),
    ],
  },
] as const

export function findAzCore1Gate(gateId: string): AzCore1GateDefinition | undefined {
  return azCore1GateRegistry.find(gate => gate.gate_id === gateId)
}

export function assertAzCore1GateOption(
  gateId: string,
  optionId: string,
): GateOption {
  const gate = findAzCore1Gate(gateId)
  const selected = gate?.options.find(option => option.option_id === optionId)
  if (!selected) throw new Error(`Unknown AZ Core 1 Gate option: ${gateId}/${optionId}`)
  return selected
}
