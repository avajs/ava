import {defineConfig} from 'ava/config';

export default defineConfig(async ({projectDir}) => ({
	environmentVariables: {
		AVA_PROJECT_DIR: projectDir,
	},
}));
