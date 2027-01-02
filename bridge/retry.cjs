// Reconcile unknown outcomes before considering another attempt.
function decide({attempt,limit,state}) {
  if(!Number.isSafeInteger(attempt)||!Number.isSafeInteger(limit)||attempt<1||limit<attempt||
     !['failed','unknown','delivered','accepted','cancelled'].includes(state))throw Error('Invalid attempt')
  const retry=state==='failed'&&attempt<limit
  return {action:retry?'retry':state==='unknown'?'reconcile':state==='delivered'?'accept':'stop',
          delayTicks:retry?2**Math.min(attempt-1,6):0}
}
if(require.main===module)console.log(JSON.stringify(decide(JSON.parse(process.argv[2]))))
module.exports={decide}
