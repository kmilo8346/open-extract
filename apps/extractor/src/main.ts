import extractors from './extractors';
import { closeExtractorDb } from './lib';

const DEBUG_EXTRACTOR = process.env['DEBUG_EXTRACTOR'];

const run = async () => {
  try {
    // Corriendo en modo debug
    if (DEBUG_EXTRACTOR) {
      console.log(`Running in debug mode...`);

      // Encuentro el extractor
      const toDebug = extractors.find(
        (e) => e.config.source === DEBUG_EXTRACTOR
      );

      if (!toDebug) {
        console.error(`Extractor ${DEBUG_EXTRACTOR} not found`);
      } else {
        await toDebug.debug();
      }
    }
    // Corriendo en modo producción
    else {
      // Ejecuto los extractores
      for (const extractor of extractors) {
        await extractor.extract();
      }
    }
  } finally {
    await closeExtractorDb();
  }

  process.exit(0);
};

run();
