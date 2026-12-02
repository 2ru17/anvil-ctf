import { stat } from 'node:fs/promises';
import { Router } from 'express';
import { BadRequestError, NotFoundError } from '../errors.js';
import { safeExecFile } from '../exec/safeExec.js';
import { assertValidJobId, resolveContainedJobPath } from '../security/pathContainment.js';
import { getJob } from '../triage/jobStore.js';

const recipes = new Map<string, readonly [string, ...string[]]>([
  ['file', ['file', '-b', '--']],
  ['hex', ['xxd', '-l', '128', '--']],
  ['sha256', ['sha256sum', '--']],
]);

export const knowledgeRouter = Router();

knowledgeRouter.post('/run/:recipe', async (req, res, next) => {
  try {
    const recipe = recipes.get(req.params.recipe ?? '');
    if (!recipe) throw new BadRequestError('Unknown knowledge command');
    const jobId = assertValidJobId(typeof req.body?.jobId === 'string' ? req.body.jobId : undefined);
    const job = getJob(jobId);
    if (!job) throw new NotFoundError('Triage job', jobId);

    const { jobRoot, targetPath, normalizedRelative } = await resolveContainedJobPath(
      jobId, job.inputRelativePath, { requireExisting: true },
    );
    if (!normalizedRelative.startsWith('input/') || !(await stat(targetPath)).isFile()) {
      throw new NotFoundError('Triage input', jobId);
    }

    const [binary, ...options] = recipe;
    const result = await safeExecFile(binary, [...options, targetPath], { cwd: jobRoot });
    res.json({ data: result });
  } catch (error) {
    next(error);
  }
});
