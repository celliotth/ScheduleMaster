import type { Language, RoleId } from '../types';
import { addDays, parseDate, weekdayOf } from './time';

export const LANGUAGES: { id: Language; label: string; short: string }[] = [
  { id: 'en', label: 'English', short: 'EN' },
  { id: 'es', label: 'Español', short: 'ES' },
];

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'es';
}

export function languageFrom(value: unknown, fallback: Language = 'en'): Language {
  return isLanguage(value) ? value : fallback;
}

const MONTHS: Record<Language, string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
};

const WEEKDAYS: Record<Language, string[]> = {
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  es: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'],
};

const WEEKDAYS_SHORT: Record<Language, string[]> = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  es: ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'],
};

const ROLE_NAMES: Record<Language, Record<RoleId, string>> = {
  en: {
    'front-desk': 'Front Desk',
    breakfast: 'Breakfast',
    laundry: 'Housekeeping',
    maintenance: 'Maintenance',
  },
  es: {
    'front-desk': 'Recepción',
    breakfast: 'Desayuno',
    laundry: 'Limpieza',
    maintenance: 'Mantenimiento',
  },
};

const STRINGS: Record<string, { en: string; es: string }> = {
  weeklyStaffSchedule: { en: 'weekly staff schedule', es: 'horario semanal del personal' },
  published: { en: 'Published', es: 'Publicado' },
  draft: { en: 'Draft — not yet approved', es: 'Borrador — sin aprobar' },
  printed: { en: 'Printed', es: 'Impreso' },
  staffSignIn: { en: 'Staff sign-in', es: 'Acceso del personal' },
  scanLiveRota: { en: 'Scan for the live rota · PIN required', es: 'Escanee el horario en vivo · PIN requerido' },
  codeValidUntil: { en: 'Code valid until', es: 'Código válido hasta' },
  weeklyRota: { en: 'Weekly rota', es: 'Horario semanal' },
  publishedBlurb: {
    en: 'Approved and ready for the wall. Running Auto-fill reopens it for review.',
    es: 'Aprobado y listo para colgar. Al volver a generar, se abre para revisión.',
  },
  draftBlurb: {
    en: 'Everything in one sheet. Red cells need cover; approve it when it looks right.',
    es: 'Todo en una hoja. Las celdas rojas necesitan cobertura; apruébelo cuando esté listo.',
  },
  viewing: { en: 'Viewing', es: 'Viendo' },
  rotaGrid: { en: 'Rota grid', es: 'Cuadrícula' },
  assignmentList: { en: 'Assignment list', es: 'Lista de turnos' },
  groupByHotel: { en: 'Group by hotel', es: 'Agrupar por hotel' },
  groupByType: { en: 'Group by team type', es: 'Agrupar por tipo' },
  allLocations: { en: 'All locations', es: 'Todos los hoteles' },
  shiftsStillNeedCover: { en: 'shifts still need coverage.', es: 'turnos aún necesitan cobertura.' },
  autoTried: {
    en: 'The auto-scheduler has already tried longer shifts, overtime and extra hours. Use Assign in the red cells, or update availability under Team.',
    es: 'El planificador ya intentó turnos más largos, horas extra y sobretiempo. Use Asignar en las celdas rojas o actualice la disponibilidad en Equipo.',
  },
  ruleConflict: { en: 'rule conflict', es: 'conflicto de regla' },
  ruleConflicts: { en: 'rule conflicts', es: 'conflictos de reglas' },
  reviewRules: { en: 'Review rules', es: 'Revisar reglas' },
  everythingCovered: {
    en: 'Everything is covered. Check the hours by person below, then hit Approve & publish.',
    es: 'Todo está cubierto. Revise las horas por persona abajo y luego pulse Aprobar y publicar.',
  },
  roles: { en: 'Roles', es: 'Puestos' },
  needsCover: { en: 'Needs cover', es: 'Necesita cobertura' },
  extendedOvertime: { en: 'Extended / overtime', es: 'Extendido / sobretiempo' },
  shift: { en: 'Shift', es: 'Turno' },
  covered: { en: 'covered', es: 'cubierto' },
  open: { en: 'open', es: 'abiertos' },
  noCoverage: {
    en: 'No coverage set up yet — add shifts under Hotel settings.',
    es: 'Aún no hay cobertura — añada turnos en Ajustes del hotel.',
  },
  hotels: { en: 'Hotels', es: 'Hoteles' },
  people: { en: 'people', es: 'personas' },
  shifts: { en: 'shifts', es: 'turnos' },
  scheduledHours: { en: 'scheduled hours', es: 'horas programadas' },
  hoursByPerson: { en: 'Hours by person', es: 'Horas por persona' },
  hoursHelp: {
    en: 'Targets keep shifts fair; anything over a person’s max is flagged before approval.',
    es: 'Los objetivos mantienen los turnos justos; lo que supera el máximo se marca antes de aprobar.',
  },
  teamMember: { en: 'Team member', es: 'Persona' },
  worksAt: { en: 'Works at', es: 'Trabaja en' },
  days: { en: 'Days', es: 'Días' },
  scheduled: { en: 'Scheduled', es: 'Programado' },
  target: { en: 'Target', es: 'Objetivo' },
  max: { en: 'Max', es: 'Máximo' },
  flags: { en: 'Flags', es: 'Avisos' },
  toReview: { en: 'to review', es: 'por revisar' },
  overMax: { en: 'Over max', es: 'Sobre el máximo' },
  weekOf: { en: 'week of', es: 'semana del' },
  noShiftsHere: { en: 'No shifts here this week.', es: 'No hay turnos esta semana.' },
  noShifts: {
    en: 'No shifts scheduled yet. Run Auto-fill, or add cover from the grid view.',
    es: 'Aún no hay turnos. Ejecute el autocompletar o añada cobertura en la cuadrícula.',
  },
  overlap: { en: 'Overlap', es: 'Solapado' },
  doubleBooked: { en: 'double-booked', es: 'con turnos solapados' },
  doubleBookedHelp: {
    en: 'The same person has overlapping times — the shifts are highlighted in yellow. Remove or move one, then publish.',
    es: 'La misma persona tiene horas solapadas — los turnos están en amarillo. Quite o mueva uno y luego publique.',
  },
  overnight: { en: '+1 day', es: '+1 día' },
  manager: { en: 'Manager', es: 'Gerencia' },
  nextDay: { en: 'next day', es: 'día siguiente' },
  removeShift: { en: 'Remove this shift', es: 'Quitar este turno' },
};

export function t(lang: Language, key: keyof typeof STRINGS): string {
  return STRINGS[key]?.[lang] ?? STRINGS[key]?.en ?? String(key);
}

export function roleNameLang(lang: Language, role: RoleId): string {
  return ROLE_NAMES[lang][role] ?? role;
}

export function weekdayShortLang(lang: Language, iso: string): string {
  return WEEKDAYS_SHORT[lang][weekdayOf(iso)];
}

export function weekdayLang(lang: Language, iso: string): string {
  return WEEKDAYS[lang][weekdayOf(iso)];
}

export function monthDayLang(lang: Language, iso: string): string {
  const date = parseDate(iso);
  return `${MONTHS[lang][date.getMonth()]} ${date.getDate()}`;
}

export function formatWeekLang(lang: Language, weekStart: string): string {
  const end = addDays(weekStart, 6);
  const start = parseDate(weekStart);
  const finish = parseDate(end);
  const months = MONTHS[lang];
  if (start.getMonth() === finish.getMonth()) {
    return `${months[start.getMonth()]} ${start.getDate()}–${finish.getDate()}, ${finish.getFullYear()}`;
  }
  if (start.getFullYear() === finish.getFullYear()) {
    return `${months[start.getMonth()]} ${start.getDate()} – ${months[finish.getMonth()]} ${finish.getDate()}, ${finish.getFullYear()}`;
  }
  return `${months[start.getMonth()]} ${start.getDate()}, ${start.getFullYear()} – ${months[finish.getMonth()]} ${finish.getDate()}, ${finish.getFullYear()}`;
}
