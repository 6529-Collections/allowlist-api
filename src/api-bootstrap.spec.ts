import {
  BadRequestException,
  Body,
  Controller,
  Get,
  INestApplication,
  Module,
  Post,
  Query,
  Request,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import serverlessExpress from '@codegenie/serverless-express';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ApiProperty } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { IsString, MinLength } from 'class-validator';
import { configureApiApplication } from './api-bootstrap';
import { AccessTokenGuard } from './api/auth/access-token.guard';
import { AccessTokenStrategy } from './api/auth/access.token.strategy';
import { AUTH_CONFIG, AuthConfig } from './api/auth/auth.config';
import { PublicEndpoint } from './api/auth/public-endpoint-decorator';
import { Time } from './time';
import type { Context } from 'aws-lambda';

class CompatibilityRequest {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  readonly name: string;
}

@Controller('compatibility')
class CompatibilityController {
  @PublicEndpoint()
  @Post('validate')
  validate(@Body() body: CompatibilityRequest): CompatibilityRequest {
    return body;
  }

  @PublicEndpoint()
  @Get('query')
  query(@Query('tag') tags: string[]): { tags: string[] } {
    return { tags };
  }

  @PublicEndpoint()
  @Get('error')
  error(): never {
    throw new BadRequestException('Expected validation error');
  }

  @Get('protected')
  protected(@Request() request: { user: { wallet: string } }): {
    wallet: string;
  } {
    return request.user;
  }
}

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.register({ secret: 'compatibility-test-secret' }),
  ],
  controllers: [CompatibilityController],
  providers: [
    AccessTokenStrategy,
    {
      provide: AUTH_CONFIG,
      useValue: {
        authTokenSecret: 'compatibility-test-secret',
        refreshTokenSecret: 'compatibility-refresh-secret',
        authTokenExpiry: Time.seconds(300),
        refreshTokenExpiry: Time.seconds(600),
      } satisfies AuthConfig,
    },
    {
      provide: APP_GUARD,
      useClass: AccessTokenGuard,
    },
  ],
})
class CompatibilityModule {}

describe('Nest, Express, validation, Swagger, and auth compatibility', () => {
  let app: INestApplication;
  let baseUrl: string;
  let jwtService: JwtService;

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({
      imports: [CompatibilityModule],
    }).compile();

    app = testingModule.createNestApplication();
    configureApiApplication(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    jwtService = app.get(JwtService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('preserves DTO validation responses and successful body handling', async () => {
    const validate = (name: string) =>
      fetch(`${baseUrl}/compatibility/validate`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });

    const valid = await validate('valid');
    expect(valid.status).toBe(201);
    expect(valid.headers.get('content-type')).toMatch(/^application\/json\b/i);
    expect(await valid.json()).toStrictEqual({ name: 'valid' });

    const invalid = await validate('');
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('content-type')).toMatch(
      /^application\/json\b/i,
    );
    const body = await invalid.json();
    expect(body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
    });
    expect(body.message).toContain(
      'name must be longer than or equal to 2 characters',
    );
  });

  it('keeps Express 4-compatible array query parsing', async () => {
    const response = await fetch(
      `${baseUrl}/compatibility/query?tag[]=one&tag[]=two`,
      { redirect: 'manual' },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(
      /^application\/json\b/i,
    );
    expect(await response.json()).toStrictEqual({ tags: ['one', 'two'] });
  });

  it('preserves Nest exception status codes and response shape', async () => {
    const response = await fetch(`${baseUrl}/compatibility/error`, {
      redirect: 'manual',
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toMatch(
      /^application\/json\b/i,
    );
    expect(await response.json()).toStrictEqual({
      statusCode: 400,
      message: 'Expected validation error',
      error: 'Bad Request',
    });
  });

  it('serves Swagger UI and an OpenAPI schema generated from decorators', async () => {
    const ui = await fetch(`${baseUrl}/api`, { redirect: 'manual' });
    await ui.text();
    expect(ui.status).toBe(200);
    expect(ui.headers.get('content-type')).toMatch(/text\/html/);

    const response = await fetch(`${baseUrl}/api-json`, { redirect: 'manual' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(
      /^application\/json\b/i,
    );
    const document = await response.json();
    expect(document.openapi).toBe('3.0.0');
    expect(document.paths).toHaveProperty('/compatibility/validate');
    expect(document.components.schemas).toHaveProperty(
      CompatibilityRequest.name,
    );
  });

  it('retains public-route bypass and JWT authentication behavior', async () => {
    const query = await fetch(`${baseUrl}/compatibility/query`, {
      redirect: 'manual',
    });
    await query.text();
    expect(query.status).toBe(200);

    const url = `${baseUrl}/compatibility/protected`;
    const anonymous = await fetch(url, { redirect: 'manual' });
    await anonymous.text();
    expect(anonymous.status).toBe(401);

    const token = jwtService.sign({
      sub: '0xABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD',
    });

    const authenticated = await fetch(url, {
      redirect: 'manual',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(authenticated.status).toBe(200);
    expect(authenticated.headers.get('content-type')).toMatch(
      /^application\/json\b/i,
    );
    expect(await authenticated.json()).toStrictEqual({
      wallet: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
    });
  });

  it('continues to emit permissive CORS headers', async () => {
    const response = await fetch(`${baseUrl}/compatibility/validate`, {
      method: 'OPTIONS',
      redirect: 'manual',
      headers: {
        origin: 'https://example.test',
        'access-control-request-method': 'POST',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.has('x-powered-by')).toBe(false);
  });

  it('serves API Gateway v1 events through the maintained Lambda adapter', async () => {
    const adapter = serverlessExpress({
      app: app.getHttpAdapter().getInstance(),
    }) as unknown as (
      event: unknown,
      context: Context,
    ) => Promise<{ statusCode: number; body: string }>;
    const response = await adapter(
      {
        body: null,
        headers: {},
        httpMethod: 'GET',
        isBase64Encoded: false,
        multiValueHeaders: {},
        multiValueQueryStringParameters: { tag: ['lambda'] },
        path: '/compatibility/query',
        pathParameters: null,
        queryStringParameters: { tag: 'lambda' },
        requestContext: {},
        resource: '/{proxy+}',
        stageVariables: null,
      },
      {} as Context,
    );

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ tags: 'lambda' });
  });
});
