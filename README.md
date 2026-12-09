# amour@terminal

Une fausse fenêtre de terminal, une enveloppe dessinée avec des 0 et des 1 et un petit cœur qui n’attend que d’être libéré.

Projet 100 % HTML, CSS et JavaScript, **sans dépendance ni étape de build**.

## Lancer le projet en local

### Avec un serveur local (recommandé)

Depuis le dossier du projet :

```bash
python3 -m http.server 8000
```

Puis ouvrir [http://localhost:8000/](http://localhost:8000/).

### Sans serveur

Il est aussi possible de double-cliquer sur `index.html`, mais un petit serveur local évite les différences de comportement entre navigateurs et permet de tester l’aperçu dans de bonnes conditions.

## Utilisation

- Cliquer ou toucher l’enveloppe, ou appuyer sur `Entrée` / `Espace` lorsque le terminal a le focus.
- Un premier clic ouvre le rabat, puis fait sortir le cœur.
- Une fois ouvert, un nouveau clic range le cœur et referme l’enveloppe.
- Les clics pendant une animation sont ignorés.
- `?preview` dans l’URL fige l’animation et le fond de 0 et de 1, pour refaire une capture propre de l’état fermé.

## Fichiers

```text
lettre-terminal/
├── index.html
├── style.css
├── script.js
├── preview.png   # image Open Graph 1200 × 630, enveloppe fermée
└── README.md
```

## Mettre en ligne sur GitHub Pages

1. Créer un dépôt GitHub nommé `lettre-terminal`.

2. Les URLs Open Graph de `index.html` sont déjà réglées pour le compte GitHub **`maximem099-gif`** et le dépôt `lettre-terminal` :

   ```html
   <meta property="og:image" content="https://maximem099-gif.github.io/lettre-terminal/preview.png">
   <meta property="og:url" content="https://maximem099-gif.github.io/lettre-terminal/">
   <meta name="twitter:image" content="https://maximem099-gif.github.io/lettre-terminal/preview.png">
   ```

   Si le dépôt est renommé ou si un domaine personnalisé est utilisé, adaptez ces trois lignes en conséquence.

3. Depuis le dossier du projet, initialiser et pousser le dépôt :

   ```bash
   git init
   git add .
   git commit -m "Ajoute la lettre terminal"
   git branch -M main
   git remote add origin https://github.com/maximem099-gif/lettre-terminal.git
   git push -u origin main
   ```

4. Sur GitHub, ouvrir **Settings → Pages**.

5. Dans **Build and deployment**, choisir **Deploy from a branch**, puis la branche `main` et le dossier `/ (root)`. Enregistrer.

6. Après une à deux minutes, le site est disponible à l’adresse :

   ```text
   https://maximem099-gif.github.io/lettre-terminal/
   ```

7. Vérifier que l’image d’aperçu est publique :

   ```text
   https://maximem099-gif.github.io/lettre-terminal/preview.png
   ```

## Aperçu Discord / réseaux sociaux

Les balises Open Graph utilisent une URL **absolue** pour `preview.png`, car Discord ne résout pas les chemins relatifs. L’image doit être présente à la racine du site et accessible publiquement.

Discord met les aperçus en cache. Après une modification de l’image ou des balises, il peut être nécessaire d’attendre ou de forcer un nouvel aperçu (en renvoyant le lien, ou en changeant temporairement l’URL de l’image).

L’image `preview.png` montre volontairement l’enveloppe encore fermée, pour garder la surprise.

## Notes techniques

- Le canvas n’utilise **que les caractères `0` et `1`** : enveloppe, cœur, halo, particules, ondes et fond. Seuls le titre de la fenêtre et l’indication « clique pour ouvrir » restent du texte HTML.
- Deux palettes de **16 niveaux de luminosité** sont préparées à l’avance : rose clair de l’enveloppe (`#ff9ec4`) et rose plus foncé du cœur (`#e0457b`). Les chiffres sont pré-rendus en images (sprites) pour chaque niveau, puis composés sur le canvas.
- La grille mesure environ 9 px par cellule sur ordinateur et 7 px sur mobile, avec un rendu adapté au `devicePixelRatio` (plafonné à 2) pour rester net.
- Les couches statiques (enveloppe fermée/ouverte, cœur, halo) sont mises en cache sur des canvas hors écran. Les états au repos restent ainsi très légers, avec des temps de rendu inférieurs à la cible de 16,7 ms.
- Les chiffres du fond se renouvellent par vagues lumineuses lentes. À l’ouverture, des particules de `0` et de `1` s’échappent du rabat ; chaque battement du cœur émet une onde douce.
- `prefers-reduced-motion` est respecté : plus de flottement, de battement, de particules, d’ondes ni de vagues de chiffres. L’ouverture, la fermeture et l’accès clavier restent fonctionnels.
- L’animation est pilotée par le temps (timestamps `requestAnimationFrame`), pas par le nombre d’images : elle reste régulière même si le framerate varie.
- L’accès clavier est prévu : le canvas est focusable, utilise `Entrée` / `Espace` et expose un état accessible.
- Les chemins vers `style.css` et `script.js` sont relatifs, compatibles GitHub Pages.
