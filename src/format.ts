const zone = { timeZone: 'America/Argentina/Buenos_Aires' };
export const date = (value: string) => new Date(value).toLocaleString('es-AR', { ...zone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
export const day = (value: string) => new Date(value).toLocaleDateString('es-AR', zone);
/** Fecha sin hora (AAAA-MM-DD): no se convierte de huso para no correrla un día. */
export const plainDate = (value: string) => value.split('-').reverse().join('/');
export const queries = (n: number) => n === 1 ? '1 consulta' : n + ' consultas';
export const evidenceLabel = { supported: 'Con respaldo documental', partial: 'Evidencia parcial', insufficient: 'Evidencia insuficiente' };
