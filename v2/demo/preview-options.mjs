export function resolveHydroPreview(params, { isMapbox, manualMode, level, subdivisions }) {
  const requested = params.get('hydro');
  const waterDisabled = params.get('water') === '0';
  const hydro = isMapbox && (requested === '1' ||
    (!manualMode && requested !== '0' && !waterDisabled));

  if (!hydro) return { hydro, level, subdivisions };
  if (waterDisabled) throw new Error('HYDRO_WATER_REQUIRED');

  return { hydro, level: level === 21 ? 21 : 19, subdivisions: 32 };
}
