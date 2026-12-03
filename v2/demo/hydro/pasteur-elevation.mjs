import { compileElevationSurvey } from './elevation-survey.mjs';
import survey from '../regional/catalog/pasteur-elevation.json';

const elevation=compileElevationSurvey(survey,{key:'pasteur-rge-alti',featherMeters:16});
export const PASTEUR_ELEVATION_CREDIT=`<a href="${survey.citation}">© IGN · RGE ALTI</a>`;
export const pasteurReliefTouches=elevation.touches;
export const applyPasteurElevation=elevation.apply;
