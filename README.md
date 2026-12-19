# FuelRadar

Мобильный каталог АЗС. Водитель выбирает регион, город и вид топлива. Список работает без геолокации и без карты. Предусмотрены поиск, избранное, переход в навигатор и сообщения водителей.

**Статус проекта — бета-версия каталога.** По умолчанию продажи неизвестны. Зелёная отметка требует свежего подтверждения по конкретной АЗС и марке от подключённого оператора. Цена, адрес и отдельный отзыв не подтверждают наличие. Открытая сборка не содержит учётных данных поставщиков.

## Локальный запуск

Нужны Node.js 24.15+ в ветке 24.x и npm. Без переменных подключения используется локальная база PGlite с PostGIS.

```sh
npm ci
npm run build
npm start
```

[Открыть каталог](http://127.0.0.1:4173). Для отдельного демонстрационного стенда запустите `npm run demo` и откройте [демо](http://127.0.0.1:4174). Демонстрационные станции вымышлены.

## Проверка

```sh
npm run check
npx playwright install chromium webkit firefox
npm run e2e
```

[Описание API](docs/openapi.json) · [Миграции](infra/) · [Тесты](tests/)

## Данные

Для внешних отметок в России задайте `FUEL_NOTES=true` в окружении сервера после согласования [условий использования API](https://github.com/tylnyi/Gde-Benzin-Skill/blob/v1.1.0/skills/gde-benzin/references/api-terms.md). Используются [Где бензин](https://gde-benzin.ru/) и [Автор проекта — Дмитрий Тыльный](https://www.youtube.com/@d_tylnyi). Исторические отметки отображаются отдельно от статуса продажи и не создают рекомендации. Запрос отправляется для выбранной территории. Геопозиция водителя не передаётся.

Каталог Крыма и Севастополя в data/crimea.json подготовлен по [выгрузке Geofabrik](https://download.geofabrik.de/russia/crimean-fed-district.html) от 18.12.2026.

- Каталоги на основе [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) в data/ru.json и других региональных файлах OSM обработаны FuelRadar и распространяются на условиях [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Дата каждого среза указана в поле date. Сохранены идентификаторы и доступны скрипты преобразования.
- Отдельный data/fr.json получен из [DGCCRF](https://data.economie.gouv.fr/explore/assets/prix-des-carburants-en-france-flux-instantane-v2/) 16.12.2026 с проверкой границ IGN. [Licence Ouverte v2.0](https://www.data.gouv.fr/pages/legal/licences/etalab-2-0).
- Карта использует [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles и © OpenStreetMap contributors. Данные карт не участвуют в подтверждении продажи.
