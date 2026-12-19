import { HttpService } from '@nestjs/axios';
import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { jest } from '@jest/globals';
import {
  AlchemyApiClient,
  AlchemyJsonRpcProvider,
} from '../../alchemy-api/alchemy-api.client';
import { AlchemyApiService } from '../../alchemy-api/alchemy-api.service';
import { AlchemyConfig } from '../../alchemy-api/alchemy.config';
import { configureApiApplication } from '../../api-bootstrap';
import { EtherscanApiService } from '../../etherscan-api/etherscan-api.service';
import { SeizeApiService } from '../../seize-api/seize-api.service';
import { TransposeApiService } from '../../transpose-api/transpose-api.service';
import { OtherController } from './other.controller';
import { OtherService } from './other.service';

const CONTRACT = '0x1111111111111111111111111111111111111111';

describe('EMMA collection metadata HTTP routes', () => {
  const axiosGet = jest.fn();
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const client = new AlchemyApiClient(
      new AlchemyConfig({ key: 'test-key' }),
      { axiosRef: { get: axiosGet } } as unknown as HttpService,
      {} as AlchemyJsonRpcProvider,
    );
    const service = new OtherService(
      new AlchemyApiService(client),
      {} as TransposeApiService,
      {} as SeizeApiService,
      {} as EtherscanApiService,
    );
    const module = await Test.createTestingModule({
      controllers: [OtherController],
      providers: [{ provide: OtherService, useValue: service }],
    }).compile();
    app = module.createNestApplication({ logger: false });
    configureApiApplication(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  beforeEach(() => {
    axiosGet.mockReset();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns 404 for retired keyword search without contacting Alchemy', async () => {
    const response = await fetch(`${baseUrl}/other/search-contract-metadata`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keyword: 'memes' }),
    });
    await response.text();
    expect(response.status).toBe(404);

    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('removes keyword search from OpenAPI while preserving shared metadata schemas', async () => {
    const response = await fetch(`${baseUrl}/api-json`, { redirect: 'manual' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(
      /^application\/json\b/i,
    );
    const document = await response.json();

    expect(document.paths).not.toHaveProperty(
      '/other/search-contract-metadata',
    );
    expect(document.components.schemas).not.toHaveProperty(
      'SearchContractMetadataRequestApiModel',
    );
    const metadataSchema = {
      $ref: '#/components/schemas/SearchContractMetadataResponseApiModel',
    };
    expect(
      document.paths['/other/contract-metadata/{contract}'].get.responses['200']
        .content['application/json'].schema,
    ).toEqual(metadataSchema);
    expect(
      document.paths['/other/memes-collections'].get.responses['200'].content[
        'application/json'
      ].schema,
    ).toEqual({ type: 'array', items: metadataSchema });
  });

  it('preserves arbitrary-contract metadata through the supported exact-address endpoint', async () => {
    axiosGet.mockResolvedValue({
      data: {
        address: CONTRACT,
        name: 'Another collection',
        tokenType: 'ERC721',
        openseaMetadata: {
          imageUrl: 'https://example.com/collection.png',
          description: 'Collection description',
          safelistRequestStatus: 'verified',
        },
      },
    });

    const response = await fetch(
      `${baseUrl}/other/contract-metadata/${CONTRACT}`,
      {
        redirect: 'manual',
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(
      /^application\/json\b/i,
    );
    expect(await response.json()).toStrictEqual({
      id: CONTRACT,
      address: CONTRACT,
      name: 'Another collection',
      tokenType: 'ERC721',
      floorPrice: null,
      imageUrl: 'https://example.com/collection.png',
      description: 'Collection description',
      allTimeVolume: null,
      openseaVerified: true,
    });

    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(axiosGet).toHaveBeenCalledWith(
      'https://eth-mainnet.g.alchemy.com/nft/v3/test-key/getContractMetadata',
      {
        params: { contractAddress: CONTRACT },
        headers: { accept: '*/*' },
      },
    );
  });

  it.each(['empty', 'unavailable'])(
    'keeps all five shortcuts available when external metadata is %s',
    async (providerState) => {
      if (providerState === 'empty') {
        axiosGet.mockResolvedValue({ data: null });
      } else {
        axiosGet.mockRejectedValue(new Error('provider unavailable'));
      }

      const response = await fetch(`${baseUrl}/other/memes-collections`, {
        redirect: 'manual',
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(
        /^application\/json\b/i,
      );
      const collections = await response.json();

      expect(collections).toHaveLength(5);
      expect(
        collections.map((collection: { name: string; tokenType: string }) => [
          collection.name,
          collection.tokenType.toUpperCase(),
        ]),
      ).toEqual([
        ['The Memes by 6529', 'ERC1155'],
        ['Meme Lab', 'ERC1155'],
        ['6529 Gradient', 'ERC721'],
        ['6529 RAW', 'ERC721'],
        ['6529 Intern JPGs', 'ERC1155'],
      ]);
      expect(collections[4].id).toBe(
        '0x495f947276749ce646f68ac8c248420045cb7b5e:opensea-6529internjpg',
      );
      expect(axiosGet).toHaveBeenCalledTimes(4);
      for (const [url] of axiosGet.mock.calls) {
        expect(url).toBe(
          'https://eth-mainnet.g.alchemy.com/nft/v3/test-key/getContractMetadata',
        );
      }
    },
  );
});
