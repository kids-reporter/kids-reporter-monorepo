# @kids-reporter/cms

## Preface

此Repo

- 使用[KeystoneJS 6](https://keystonejs.com/docs)來產生CMS服務。
- 串接 Cloud Build 產生 Docker image 和部署到 Cloud Run 上。

cloud builds:

- [dev-cms](https://console.cloud.google.com/cloud-build/triggers;region=asia-east1/edit/05145244-79e4-4fd7-aa15-8194c42f970d?project=kids-reporter)
- [staging-cms](https://console.cloud.google.com/cloud-build/triggers;region=asia-east1/edit/360f6643-87ba-43c2-9ec6-a9b4c1203fd1?project=kids-reporter)
- [prod-cms](https://console.cloud.google.com/cloud-build/triggers;region=asia-east1/edit/48228550-f19c-41b1-83f9-abee00765804?project=kids-reporter)

cloud runs:

- [dev-cms](https://console.cloud.google.com/run/detail/asia-east1/dev-cms?project=kids-reporter)
- [staging-cms](https://console.cloud.google.com/run/detail/asia-east1/staging-cms?project=kids-reporter)
- [prod-cms](https://console.cloud.google.com/run/detail/asia-east1/prod-cms?project=kids-reporter)

Cloud Build 部署完整的 CMS 與 Admin UI。CMS 的 `/app/packages/cms/public/files`
與 `/app/packages/cms/public/images` 由 Cloud Run 直接掛載 Cloud Storage volume，
container 不再自行啟動 gcsfuse。

## Environment Variables

相關環境變數可以參考 [`environment-variables.ts`](https://github.com/kids-reporter/kids-reporter-monorepo/blob/dev/packages/cms/environment-variables.ts) 檔案。

其中值得注意的是，`NODE_ENV` 除了 convention 的 `development` 和 `production` 之外，亦有 `test`的選項。當 `NODE_ENV=test` 時，Keystone server 會關閉 Role-based Authentication，不再檢查 request 是否可以 Query/Create/Update/Delete Keystone 的資源，[請見相關程式碼](https://github.com/kids-reporter/kids-reporter-monorepo/blob/dev/packages/cms/lists/utils/access-control-list.ts#L22-L24)。

若要在 local 端直接測試 CMS GraphQL，可使用 `NODE_ENV=test yarn dev` 啟動略過 role access checks 的開發 server。

## Getting started on local environment

### Start postgres instance

CMS 的本機開發與部署皆使用 PostgreSQL。請設定 `DATABASE_PROVIDER=postgresql`，
並讓 `DATABASE_URL` 指向 PostgreSQL。CMS 的 Prisma migrations 使用 PostgreSQL，
文章版本功能也依賴 `PostRevision.snapshot` 的 `Json` 欄位和 `SELECT ... FOR UPDATE` 列鎖。
目前的 Prisma 5.22 在選用 SQLite 時會因 `Json` 欄位而無法產生 Prisma Client。

在起 CMS 服務前，需要在 local 端先起 postgres database。
而我們可以透過 [Docker](https://docs.docker.com/) 快速起 postgres database。
在電腦上安裝 Docker 的方式，可以參考 [Docker 安裝文件](https://docs.docker.com/engine/install/)。
安裝 Docker 後，可以執行以下 command 來產生 local 端需要的 postgres 服務。

```bash
docker run -p 5432:5432 --name kids-cms -e POSTGRES_PASSWORD=password -e POSTGRES_USER=user -e POSTGRES_DB=kids -d postgres
```

註：
`POSTGRES_PASSWORD`, `POSTGRES_USER` 和 `POSTGRES_DB` 都可更動。
只是要注意，改了後，在起 CMS 的服務時，也要更改傳入的 `DATABASE_URL` 環境變數。

### Install dependencies

我們透過 yarn 來安裝相關套件。

```bash
yarn install
```

### Start dev instance

確定 postgres 服務起來和相關套件安裝完畢後，可以執行以下 command 來起 CMS 服務

```bash
yarn dev
```

or

```bash
npm run dev
```

如果你的 database 的設定與上述不同，
可以透過 `DATABASE_URL` 環境變數傳入。

```bash
DATABASE_URL=postgres://anotherAccount:anotherPasswd@localhost:5433/anotherDatabase yarn dev
// or
DATABASE_URL=postgres://anotherAccount:anotherPasswd@localhost:5433/anotherDatabase npm run dev
```

成功將服務起來後，使用瀏覽器打開 [http://localhost:3000](http://localhost:3000)，便可以開始使用 CMS 服務。

### GraphQL playground

起 CMS 服務後，我們可以透過 [http://localhost:3000/api/graphql](http://localhost:3000/api/graphql) 來使用 GraphQL playground。

### Database Migration （建議同步參考 [Keystone 文件](https://keystonejs.com/docs/guides/database-migration#title)）

Keystone 底層是透過 [Prisma](https://github.com/prisma/prisma)來管理資料庫（Postgres）。
當我們更動 Keystone List，例如：`lists/post.ts`，Keystone 會根據改動調整 `schema.grahpql` 和 `schema.prisma` 兩個檔案。
`schema.graphql` 會影響 GraphQL API 的 schema，而 `schema.prisma` 則會影響與資料庫的串接。

在 `migrations/` 資料夾底下，存放所有 migration 的歷史紀錄。
在部署 CMS 服務到 Cloud Run 上時，Keystone 會逐一執行 `migrations/` 底下的檔案，確保資料庫現有的 schema 與要部署的程式碼相符。
因此，當 `schema.prisma` 檔案有所更動時，我們就需要執行 database migration，並將改動的內容寫進 `migrations/` 資料夾底下。

#### 1. 產生新的 `schema.prisma` 和 database schema

上述有說到，當有新的 `schema.prisma` 時，要產生新的 migration 檔案。
但是，我們要怎麼根據修改的 list 去產生新的 `schema.prisma` 呢？
我們需要在 local 端跑 `yarn dev` 。
`yarn dev` 會預設會執行 auto migration，所以會將新的 list 所產生的 schema 直接覆蓋 database 的 schema，
也會修改 `schema.prisma`。

#### 2. 產生 migration 檔案

當 database 的 schema 有所改動，其 databsase schema 就會與 `migrations/` 底下的檔案產生差異，
我們會需要為這些差異產生新的 migration 檔案。
以下是推薦的做法：

1. (optional) Stop the Docker database instance if necessary.

   ```bash
   docker stop kids-cms;
   ```

2. Run a new Docker container for the database migration.

   ```bash
   docker run -p 5432:5432 --name kids-cms-migration -e POSTGRES_PASSWORD=password -e POSTGRES_USER=user -e POSTGRES_DB=kids -d postgres;
   ```

   We run a new instance because Prisma migrations clean up all data before generating migration files.

3. Auto migrate new list schemas

   ```bash
   yarn dev;
   ```

   You can enter CTRL+C to stop Keystone server after auto migration done

4. Generate new migration file for schema changes

   ```bash
   yarn db-migrate:dev --name ('{action}_in_{list_name}_list' | 'remove_{field_name}_from_{list_name}_list')
   ```

   `{action}_in_{list_name}_list` or `remove_{field_name}_from_{list_name}_list` will be part of the file name of the migration file.

5. (optional) Stop the Docker container for the database migration.

   ```bash
   docker stop kids-cms-migration;
   ```

6. (optional) Start the Docker container for the database.

   ```bash
   docker start kids-cms;
   ```

7. (optional) Remove the Docker container for the database migration.

   ```bash
   docker rm kids-cms-migration;
   ```

   you may check if the container is removed by running `docker ps -a`.

#### 3. 上傳 migration 檔案和新的 schema.prisma 到 repo

Database migration 執行的時機點是在部署的時候，
因此，新產生的 `shema.prisma` 和 `migrations/example_migration_name` 檔案都需要進到 GitHub Repo 當中。
如果忘記上傳，則可能會遇到 Keystone server 跑不起來的狀況。

### Preview Server（預覽文章）

CMS 中的 post（文章）和 project（專題）具有 `draft` 與 `published` 等狀態。
一般 content API 只提供可公開內容，preview content API 則提供預覽所需的 draft 內容。

系統為了讓使用者可以看到完整的文章預覽頁，有為預覽模式建立兩個「只接受內部網路需求的 Cloud Runs」，分別是

- [prod-frontend-for-preview](https://console.cloud.google.com/run/detail/asia-east1/prod-frontend-for-preview?project=kids-reporter)
- `prod-content-api-for-preview`

`prod-frontend-for-preview` 的 server-side content requests 使用
`prod-content-api-for-preview`，由 preview content API 提供包含 draft 的內容；一般 frontend
則使用 public content API，只提供可公開內容。

為了避免「外部使用者讀取預覽文章」，`prod-frontend-for-preview` 在 Cloud Run 設定上，將 `Ingress Control` 設定成 `internal`，不讓外部網路的需求造訪。然而，此設定同樣會將「內部使用者拒於門外」。

為了讓「內部使用者」可以造訪「預覽模式的前端網站」，所以我們在 Keystone 起的 express server 上，新增了一個 proxy route，讓網址帶有 `/preview-server/` 的需求，可以被 proxy 到 `prod-frontend-for-preview` 上。請見相關[程式碼](https://github.com/kids-reporter/kids-reporter-monorepo/blob/dev/packages/cms/keystone.ts#L123-L129)。

當有使用者想要造訪 `/preview-server/` route 來讀取 `draft` 文章時，Keystone server 會驗證該 request 是否符合某個角色，若 request 能夠通過驗證，則代表該「該使用者是內部使用者」，Keystone 就會將 request proxy 到 preview server 上，否則，會將使用者導到 `/signin` 頁面，進行身份驗證。請見相關[程式碼](https://github.com/kids-reporter/kids-reporter-monorepo/blob/dev/packages/cms/express-mini-apps/preview/app.ts#L54-L58)。

### Troubleshootings

#### Q1: 我在 `packages/cms` 資料夾底下跑 `yarn install` 時，在 `yarn postinstall` 階段發生錯誤。

A1: 如果錯誤訊息與 `@kids-reporter/(draft-editor|draft-renderer|cms-core|)` 有關，可以嘗試先到 `packages/(draft-editor|draft-renderer|core)` 底下，執行 `yarn build`。

確保 local 端有相關的檔案可以讓 `packages/cms` 載入。
