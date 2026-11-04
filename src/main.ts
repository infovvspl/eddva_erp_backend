import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { checkAuthEnv } from './common/utils/module-secret.util';

async function bootstrap() {
  const authEnv = checkAuthEnv();
  authEnv.warnings.forEach((warning) => console.warn(`Auth config warning: ${warning}`));
  if (authEnv.fatal.length > 0) {
    console.error(`Auth config invalid, refusing to start:\n - ${authEnv.fatal.join('\n - ')}`);
    process.exit(1);
  }

  // bodyParser off, then our own with a higher limit: a student's uploaded documents travel in the request.
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.use(require('express').json({ limit: '40mb' }));
  app.use(require('express').urlencoded({ limit: '40mb', extended: true }));

  app.enableCors();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new TransformInterceptor());

  const config = new DocumentBuilder()
    .setTitle('ERP Sales & Purchase Backend API')
    .setDescription(
      'Production-ready REST APIs for ERP Sales & Purchase Management module including Auth, RBAC, Core Masters, Vendors, Customers, Purchase Orders, Approvals, GRN, 3-Way Matching, Invoices, Payments, Sales Orders, Sales Invoices, Receipts, and Register Reports.',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  console.log(`Application is running on http://localhost:${port}`);
  console.log(`Swagger documentation available at http://localhost:${port}/api/docs`);
}
bootstrap();