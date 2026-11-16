import { LmsModuleCatalogue, ModuleCatalogueUnavailableError } from '../module-licence/lms-module-catalogue.service';
import { ModuleLicenceConfig, ModuleLicenceMode } from '../module-licence/module-licence.config';
import { ErpModulesService } from './erp-modules.service';

/**
 * The navigation list. With ERP_MODULE_LICENCE off it is exactly what it was (its own call to the LMS, null on any failure);
 * with it on it reads the SAME cached list as the licence check, and keeps the same rule: no list means null ("show everything").
 */
describe('ErpModulesService.getEnabledModulePaths', () => {
  const envBefore = { ...process.env };
  let fetched: string[];
  let lmsAnswer: () => Promise<Response>;
  let catalogueAnswer: () => Promise<string[]>;
  let catalogueAsked: string[];

  const make = (mode: ModuleLicenceMode) => {
    const config: ModuleLicenceConfig = { mode, lms: null, warnings: [] };
    const catalogue = {
      enabledPaths: async (id: string) => {
        catalogueAsked.push(id);
        return { paths: new Set(await catalogueAnswer()), source: 'cache', ageMs: 0 };
      },
    } as unknown as LmsModuleCatalogue;
    return new ErpModulesService(config, catalogue);
  };

  beforeEach(() => {
    fetched = [];
    catalogueAsked = [];
    catalogueAnswer = async () => ['/hostel', '/library'];
    lmsAnswer = async () => ({ ok: true, status: 200, json: async () => ({ data: ['/canteen'] }) }) as unknown as Response;
    process.env.LMS_BASE_URL = 'http://lms.test/';
    process.env.INTERNAL_API_KEY = 'k';
    global.fetch = (async (url: string) => {
      fetched.push(String(url));
      return lmsAnswer();
    }) as unknown as typeof fetch;
  });
  afterAll(() => {
    process.env = envBefore;
  });

  describe('flag off: unchanged', () => {
    it('asks the LMS itself, as before, and never touches the shared lookup', async () => {
      expect(await make('off').getEnabledModulePaths('school-1')).toEqual(['/canteen']);
      expect(fetched).toEqual(['http://lms.test/internal/erp/modules?instituteId=school-1']);
      expect(catalogueAsked).toEqual([]);
    });

    it('no cache: every call goes to the LMS (as before)', async () => {
      const s = make('off');
      await s.getEnabledModulePaths('school-1');
      await s.getEnabledModulePaths('school-1');
      expect(fetched).toHaveLength(2);
    });

    it.each([
      ['an error status', async () => ({ ok: false, status: 500, statusText: 'x', json: async () => ({}) }) as unknown as Response],
      ['a network failure', async () => { throw new Error('down'); }],
      ['an answer that is not a list', async () => ({ ok: true, status: 200, json: async () => ({ data: 'all' }) }) as unknown as Response],
    ])('%s gives null ("not restricted"), as before', async (_n, bad) => {
      lmsAnswer = bad;
      expect(await make('off').getEnabledModulePaths('school-1')).toBeNull();
    });

    it('no institute, or no LMS settings, gives null without calling', async () => {
      expect(await make('off').getEnabledModulePaths(null)).toBeNull();
      delete process.env.LMS_BASE_URL;
      expect(await make('off').getEnabledModulePaths('school-1')).toBeNull();
      expect(fetched).toEqual([]);
    });
  });

  describe.each<ModuleLicenceMode>(['log', 'enforce'])('flag %s: the shared, cached lookup', (mode) => {
    it('returns the same list the licence check uses, and does not call the LMS itself', async () => {
      expect(await make(mode).getEnabledModulePaths('school-1')).toEqual(['/hostel', '/library']);
      expect(catalogueAsked).toEqual(['school-1']);
      expect(fetched).toEqual([]);
    });

    it('keeps the navigation rule: when no list can be had it is null ("show everything"), never an error', async () => {
      catalogueAnswer = async () => { throw new ModuleCatalogueUnavailableError('down'); };
      expect(await make(mode).getEnabledModulePaths('school-1')).toBeNull();
    });

    it('an empty list stays an empty list (nothing enabled), not null', async () => {
      catalogueAnswer = async () => [];
      expect(await make(mode).getEnabledModulePaths('school-1')).toEqual([]);
    });

    it('no institute gives null without a lookup', async () => {
      expect(await make(mode).getEnabledModulePaths(null)).toBeNull();
      expect(catalogueAsked).toEqual([]);
    });
  });
});
