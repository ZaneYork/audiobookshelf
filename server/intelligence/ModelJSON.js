// Accept a complete JSON value plus redundant closing delimiters only. This
// never inserts words, indices, missing quotes or missing closing delimiters.
function parse(content) {
  try { return JSON.parse(content) } catch (original) {
    const text=content.trim();if(text[0]!=='{'&&text[0]!=='[')throw original
    const stack=[];let quoted=false,escaped=false
    for(let i=0;i<text.length;i++){
      const c=text[i]
      if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue}
      if(c==='"'){quoted=true;continue}
      if(c==='{'||c==='[')stack.push(c)
      else if(c==='}'||c===']'){
        if(stack.pop()!==(c==='}'?'{':'['))throw original
        if(!stack.length){const suffix=text.slice(i+1);if(!/^[\s}\]]+$/.test(suffix))throw original;return JSON.parse(text.slice(0,i+1))}
      }
    }
    throw original
  }
}
module.exports={parse}
