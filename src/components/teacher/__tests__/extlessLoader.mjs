// Lets node --test load the app's ES modules, which import siblings without a ".js"
// ending (Metro resolves those; Node does not). Test-only.
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); } catch (e) {
    if (specifier.startsWith('.') && !/\.[cm]?js$/.test(specifier)) return next(specifier + '.js', context);
    throw e;
  }
}`));
