'use strict';

// Usage: node bin/serve.ts <directory> <port>

const express: typeof import('express') = require('express');

const [,, dir, portArg] = process.argv;

if (!dir || !portArg) {
  console.error('Usage: node bin/serve.ts <directory> <port>');
  process.exit(1);
}

const port = parseInt(portArg, 10);
const app = express();

app.use(express.static(dir));

// Start the HTTP server to serve static files from the specified directory
app.listen(port, (listenError?: Error) => {
  // Express 5 also calls this back when listening fails, for example on a taken port.
  if (listenError) {
    console.error(`Could not serve ${dir}: ${listenError.message}`);
    process.exit(1);
  } else {
    console.log(`Serving ${dir} on http://localhost:${port}`);
  }
});
