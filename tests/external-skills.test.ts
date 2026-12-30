import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadAllSkills, loadExternalSkills, externalSkillRoots } from '../shared/library-skill-catalog.ts';

test('external Skill roots come from the environment and the data directory', () => {
  assert.deepEqual(externalSkillRoots({}), []);
  assert.deepEqual(externalSkillRoots({ MOTION_EXTERNAL_SKILLS_DIR: '/one' }), ['/one']);
  assert.deepEqual(externalSkillRoots({ MOTION_EXTERNAL_SKILLS_DIR: '/one:/two' }), ['/one', '/two']);
  assert.deepEqual(externalSkillRoots({ MOTION_DATA_DIR: '/data' }), [path.join('/data', 'skills')]);
  const both = externalSkillRoots({ MOTION_EXTERNAL_SKILLS_DIR: '/one', MOTION_DATA_DIR: '/data' });
  assert.deepEqual(both, ['/one', path.join('/data', 'skills')]);
});

test('a synced external Skill is indexed and read like a packaged one', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'skill-external-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'skills/engineering__ffmpeg/references'), { recursive: true });
  await writeFile(path.join(root, 'skills/engineering__ffmpeg/SKILL.md'),
    '---\nname: ffmpeg\ndescription: Video and audio processing with FFmpeg.\n---\n# Cut and trim');
  await writeFile(path.join(root, 'skills/engineering__ffmpeg/references/presets.md'), 'preset table');
  await mkdir(path.join(root, 'skills/not-a-skill'), { recursive: true });

  const env = { MOTION_EXTERNAL_SKILLS_DIR: path.join(root, 'skills') } as NodeJS.ProcessEnv;
  const skills = await loadExternalSkills(env);
  assert.equal(skills.length, 1);
  assert.equal(skills[0].id, 'engineering__ffmpeg');
  assert.equal(skills[0].title, 'ffmpeg');
  assert.equal(skills[0].description, 'Video and audio processing with FFmpeg.');
  assert(skills[0].files.includes('references/presets.md'));
  assert.equal(skills[0].instructions, await readFile(path.join(root, 'skills/engineering__ffmpeg/SKILL.md'), 'utf8'));
  assert.equal(skills[0].localSource, path.join(root, 'skills/engineering__ffmpeg'));
});

test('an external Skill never shadows a packaged Skill or a template', async t => {
  const app = await mkdtemp(path.join(tmpdir(), 'skill-app-'));
  const external = await mkdtemp(path.join(tmpdir(), 'skill-ext-'));
  t.after(() => { rm(app, { recursive: true, force: true }); rm(external, { recursive: true, force: true }); });
  await mkdir(path.join(app, 'library/skills/openmotion-ad-script'), { recursive: true });
  await writeFile(path.join(app, 'library/skills/openmotion-ad-script/SKILL.md'), '---\nname: openmotion-ad-script\ndescription: packaged\n---\n# packaged');
  await mkdir(path.join(external, 'openmotion-ad-script'), { recursive: true });
  await writeFile(path.join(external, 'openmotion-ad-script/SKILL.md'), '---\nname: openmotion-ad-script\ndescription: external copy\n---\n# external');
  await mkdir(path.join(external, 'only-external'), { recursive: true });
  await writeFile(path.join(external, 'only-external/SKILL.md'), '---\nname: only-external\ndescription: external only\n---\n# external');

  const previous = process.env.MOTION_EXTERNAL_SKILLS_DIR;
  process.env.MOTION_EXTERNAL_SKILLS_DIR = external;
  t.after(() => { if (previous === undefined) delete process.env.MOTION_EXTERNAL_SKILLS_DIR; else process.env.MOTION_EXTERNAL_SKILLS_DIR = previous; });

  const skills = await loadAllSkills(['a-template-id'], app);
  const ids = skills.map(skill => skill.id);
  assert(ids.includes('openmotion-ad-script'));
  assert(ids.includes('only-external'));
  assert.equal(skills.filter(skill => skill.id === 'openmotion-ad-script').length, 1);
  assert.equal(skills.find(skill => skill.id === 'openmotion-ad-script')!.description, 'packaged');
  assert.equal(skills.find(skill => skill.id === 'only-external')!.description, 'external only');
});
