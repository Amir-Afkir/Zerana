import {prepareRegionalData} from './regional-data.mjs';

const [config, output, extra] = process.argv.slice(2);
if (!config || !output || extra !== undefined) {
  console.error('Usage: node v2/scripts/prepare-regional-data.mjs <config.json> <new-output-directory>');
  process.exitCode = 1;
} else {
  try {
    console.log(JSON.stringify(await prepareRegionalData(config, output)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
