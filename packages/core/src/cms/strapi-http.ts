import { CmsRequestError, createCmsFetch, requestCms, type CmsWording } from './cms-http';

const STRAPI: CmsWording = {
  name: 'Strapi',
  addressField: 'Strapi API URL',
  fixByStatus: {
    401: " Check the API token in the site's setup.",
    403: ' The API token is not allowed to do this. Change its permissions in Strapi.',
    404: " Check the Strapi API URL and the collection API ID in the site's setup.",
  },
};

export { CmsRequestError as StrapiRequestError };

export const createStrapiFetch = (options?: Parameters<typeof createCmsFetch>[1]) =>
  createCmsFetch(STRAPI, options);

export const strapiFetch = createStrapiFetch();

export const requestStrapi = ({
  apiToken,
  ...call
}: Omit<Parameters<typeof requestCms>[0], 'cms' | 'authorization'> & { apiToken: string }) =>
  requestCms({ ...call, cms: STRAPI, authorization: `bearer ${apiToken}` });
