const express=require('express');const db=require('../db/db');const{requireAdmin}=require('../middleware/auth');const{requireExamAccess}=require('../utils/facultyScope');const{logActivity}=require('../utils/activityLog');const svc=require('../services/hybridSync');const appsScript=require('../services/appsScriptSync');
const router=express.Router();router.use(requireAdmin);
function exam(req,res){const e=db.prepare('SELECT*FROM exams WHERE id=?').get(req.params.examId);if(!e){res.status(404).json({error:'Exam not found.'});return null}if(!requireExamAccess(req,res,e))return null;return e}
router.get('/status',(req,res)=>res.json(svc.syncStatus(db)));
router.get('/readiness/:examId',(req,res)=>{if(!exam(req,res))return;res.json(svc.readiness(db,Number(req.params.examId)))});
router.get('/exam/:examId/package',(req,res)=>{if(!exam(req,res))return;try{const pkg=svc.buildExamPackage(db,Number(req.params.examId),{seatingMode:req.query.seating_mode,includePreferredAssignments:['1','true','yes'].includes(String(req.query.include_preferred_assignments||'').toLowerCase())});logActivity(req.admin.username,'SYNC_EXAM_PACKAGE_EXPORT',`exam=${req.params.examId} package=${pkg.package_id}`,req.ip);res.setHeader('Content-Disposition',`attachment; filename="proctify-exam-${req.params.examId}.sync.json"`);res.json(pkg)}catch(e){res.status(e.status||500).json({error:e.message})}});
router.get('/exam/:examId/results-package',(req,res)=>{if(!exam(req,res))return;try{const pkg=svc.buildResultsPackage(db,Number(req.params.examId));logActivity(req.admin.username,'SYNC_RESULTS_PACKAGE_EXPORT',`exam=${req.params.examId} package=${pkg.package_id}`,req.ip);res.setHeader('Content-Disposition',`attachment; filename="proctify-results-${req.params.examId}.sync.json"`);res.json(pkg)}catch(e){res.status(e.status||500).json({error:e.message})}});
router.post('/import',(req,res)=>{try{const pkg=req.body?.package||req.body;const result=svc.importExamPackage(db,pkg);logActivity(req.admin.username,'SYNC_EXAM_PACKAGE_IMPORT',`exam=${result.exam_id} package=${pkg.package_id}`,req.ip);res.json({message:`Exam package imported. ${result.seating.mode_label} seating auto-generated in this lab: ${result.seated}/${result.expected_students} seated, ${result.spare_systems} spare. Students still write only in lab kiosk.`,...result})}catch(e){res.status(e.status||400).json({error:e.message})}});
module.exports=router;

router.get('/apps-script/status',(req,res)=>res.json(appsScript.status()));
router.get('/apps-script/packages',async(req,res)=>{try{res.json({packages:await appsScript.listPackages()})}catch(e){res.status(e.status||502).json({error:e.message})}});
router.post('/apps-script/pull',async(req,res)=>{try{const result=await appsScript.pullAndImport(db,req.body?.package_id);logActivity(req.admin.username,'APPS_SCRIPT_PACKAGE_PULL',`exam=${result.exam_id} package=${result.package_id}`,req.ip);res.json({message:`Package pulled from faculty Drive and imported. ${result.seating.mode_label} seating auto-generated in this lab: ${result.seated}/${result.expected_students} seated. Confirm pre-exam preview, then Start Kiosk.`,...result})}catch(e){res.status(e.status||400).json({error:e.message})}});
router.post('/apps-script/push-results/:examId',async(req,res)=>{if(!exam(req,res))return;try{const result=await appsScript.pushResults(db,Number(req.params.examId));logActivity(req.admin.username,'APPS_SCRIPT_RESULTS_PUSH',`exam=${req.params.examId} package=${result.package_id}`,req.ip);res.json({message:'Results pushed to faculty Sheet/Drive.',...result})}catch(e){res.status(e.status||502).json({error:e.message})}});

// Faculty Portal (Supabase) pull/push. Same shape as the Apps Script
// routes above: pull imports + auto-seats in this lab, push sends the
// signed results package back. Secrets stay in backend/.env and are
// never returned by /supabase/status (booleans only).
const supabaseSync = require('../services/supabaseSync');
router.get('/supabase/status', (req, res) => res.json(supabaseSync.status()));
router.get('/supabase/packages', async (req, res) => {
  try { res.json({ packages: await supabaseSync.listPackages() }); }
  catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});
router.post('/supabase/pull', async (req, res) => {
  try {
    const result = await supabaseSync.pullAndImport(db, req.body?.package_id || null);
    logActivity(req.admin.username, 'SUPABASE_PACKAGE_PULL',
      `exam=${result.exam_id} package=${result.package_id}`, req.ip);
    res.json({
      message: `Package pulled from Faculty Portal and imported. ${result.seating.mode_label} `
        + `seating auto-generated in this lab: ${result.seated}/${result.expected_students} seated. `
        + 'Confirm pre-exam preview, then Start Kiosk.',
      ...result,
    });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
router.post('/supabase/push-results/:examId', async (req, res) => {
  if (!exam(req, res)) return;
  try {
    const result = await supabaseSync.pushResults(db, Number(req.params.examId),
      undefined, { force: req.body?.force === true });
    logActivity(req.admin.username, 'SUPABASE_RESULTS_PUSH',
      `exam=${req.params.examId} package=${result.package_id}`
      + `${result.already_pushed ? ' already_pushed' : ''}`, req.ip);
    res.json({
      message: result.already_pushed
        ? 'These results were already pushed to the Faculty Portal; nothing changed.'
        : 'Results pushed to Faculty Portal.',
      ...result,
    });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});
