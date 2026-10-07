const { getBoundaryManager } = require('../boundaries/BoundaryManager')
module.exports = {
  middleware(req,res,next) { return req.user?.isAdminOrUp && req.user.canUpdate ? next() : res.sendStatus(403) },
  async get(req,res) {
    try { res.json(await getBoundaryManager().intelligence.get()) }
    catch { res.status(503).json({error:'Server model settings unavailable'}) }
  },
  async put(req,res) {
    try { res.json(await getBoundaryManager().intelligence.save(req.body)) }
    catch(error) { res.status(error.status || 400).json({error:error.status===409?'Configuration changed; reload':'Invalid server model configuration'}) }
  },
  async test(req,res) {
    try { res.json(await getBoundaryManager().intelligence.testConnection(req.body)) }
    catch(error) { res.status(error.status || 400).json({error:error.status===409?'Configuration changed; save and reload':'Connection test unavailable'}) }
  }
}
