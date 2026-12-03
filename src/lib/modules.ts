/**
 * Módulos opcionais por time (P22, D32). `TeamModule.moduleKey` é texto livre no
 * banco para que acrescentar módulo não exija migration; as chaves VÁLIDAS são só
 * estas. Gating em três camadas: navegação (o item some), rota (a página lança) e
 * Server Action/query (`requireModule` em src/server/scope.ts).
 *
 * Tudo o mais é core e não é modulável: Hoje, Em observação, Equipe, Perfil,
 * Timeline, Combinados, Dailies, Registros, Desenvolvimento.
 */
export const MODULES = {
  /** /priority-validations */
  PRIORITY_VALIDATION: "PRIORITY_VALIDATION",
  /** /dev-returns */
  DEV_RETURNS: "DEV_RETURNS",
  /** O campo central em combinados e validações, e /settings/centrals. */
  CENTRALS: "CENTRALS",
  /** C9: "Por quê" do combinado (campo na daily, na revisão, no PDF e no WhatsApp) e o caso por trás. */
  AGREEMENT_WHY: "AGREEMENT_WHY",
  /** C19: roleta do scrum master (das 09h às 10h para o time). Sem ele, a escolha é automática. */
  DAILY_ROULETTE: "DAILY_ROULETTE",
  /** C23: Auditoria de Atendimentos com IA (D47). Além do módulo, exige a conta em AuditAccess. */
  ATTENDANCE_AUDIT: "ATTENDANCE_AUDIT",
  /** C32: desfecho "Não necessário" na revisão do combinado (daily, portal e extensão). */
  AGREEMENT_NOT_NEEDED: "AGREEMENT_NOT_NEEDED",
} as const

export type ModuleKey = (typeof MODULES)[keyof typeof MODULES]

export const MODULE_KEYS: readonly ModuleKey[] = Object.values(MODULES)

export function isModuleKey(value: string): value is ModuleKey {
  return (MODULE_KEYS as readonly string[]).includes(value)
}
