'use strict'

require('../server/libs/nodeCompat')

const Module = require('node:module')
if (typeof Module.registerHooks === 'function') {
  Module.registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith('/yargs/yargs')) {
        const fs = require('node:fs')
        const { fileURLToPath } = require('node:url')
        return {
          format: 'commonjs',
          shortCircuit: true,
          source: fs.readFileSync(fileURLToPath(url), 'utf8')
        }
      }
      return nextLoad(url, context)
    }
  })
}

require('../node_modules/mocha/bin/mocha')
