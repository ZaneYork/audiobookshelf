#!/usr/bin/env node
// node tools/boundaries/evaluate-recognition.js predictions.json [human-holdout.json]
const fs=require('node:fs'),{evaluate}=require('../../server/boundaries/RecognitionEvaluation')
try {
 const [predictions,gold]=process.argv.slice(2)
 if(!predictions)throw Error('Usage: evaluate-recognition.js frozen-predictions.json [human-holdout.json]')
 console.log(JSON.stringify(evaluate(JSON.parse(fs.readFileSync(predictions)),gold?JSON.parse(fs.readFileSync(gold)):null),null,2))
} catch(error){console.error(error.message);process.exitCode=1}
