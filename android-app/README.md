# Android APK (Capacitor)

Лёгкая Android-обёртка над `../app/` (без дублирования 400+ МБ книг в репозитории и `.apk`).

- Оболочка, иконки, обложки книг и `data/catalog.json` (~22 МБ) упаковываются **внутрь APK**.
- Тяжёлые PDF (`pdfs/`) и страницы книг (`images/<book>/p*.webp`) автоматически подгружаются с Cloud.ru (`https://hematology-guide.containerapps.ru`) и кэшируются офлайн через встроенный загрузчик книг.

## Сборка в облаке (GitHub Actions)

Запустите workflow **Build Android APK** вручную во вкладке **Actions** в GitHub (или создайте тег `v*`), затем скачайте артефакт `hematology-guide-debug.apk`.

## Сборка локально

Требования: Node.js 20+, Java 17, Android SDK (или Android Studio).

```bash
cd android-app
npm install
npm run prepare:web
npx cap add android
npx cap sync android
cd android && ./gradlew assembleDebug
```

Готовый файл: `android-app/android/app/build/outputs/apk/debug/app-debug.apk`.

Чтобы сменить адрес сервера с книгами:

```bash
GEM_REMOTE_ASSETS_BASE=https://your-server.example python3 ../tools/build_android_web.py
```
