"""The ten mountains, in unlock order. Every trail name below is a real, mapped piste (OpenStreetMap)."""
# must: trails that decide the 5120 m window. want: extra trails kept when they fit in it.
MOUNTAINS = [
 dict(id='deervalley', name='Deer Valley', place='Utah, USA', flag='US', osm='deervalley', must=["Stein's Way", 'Success', 'Tycoon', 'Nabob', 'Homeward Bound'],
      want=['Legal Tender', 'Orient Express', 'Narrow Gauge', 'Birdseye', 'Morning Star', 'Seldom Seen', 'Reward', 'Little Stick', 'Mayflower Bowl']),
 dict(id='niseko', name='Niseko United', place='Hokkaido, Japan', flag='JP', osm='niseko', must=['Holiday', 'Super', 'Strawberry Fields', 'Miharashi'],
      want=['Youtei Sunset', 'Superstition', 'Misoshiru', 'Blueberry Fields', 'Stairway to Heaven', 'Dabesa', 'Wonderland', 'Champion', 'Green', 'Jumbo']),
 dict(id='courchevel', name='Courchevel', place='Savoie, France', flag='FR', osm='courchevel', must=['Combe de la Saulire', 'Suisses', 'Dou du Midi', 'Grand Couloir', 'Creux'],
      want=['Chapelets', 'Marmottes', 'Biollay', 'Verdons', 'Rochers', 'Jean Blanc', 'Combe des Pylônes', 'Stade Courchevel 1850', 'Anémones']),
 dict(id='valthorens', name='Val Thorens', place='Savoie, France', flag='FR', osm='valthorens', must=['Combe de Caron', 'Piste de la Cime Caron', 'Cristaux', 'Boismint'],
      want=['Christine', 'Falaise', 'Moraine', 'Portette', 'Tête Ronde', 'Béranger', 'Blanchot', 'Génépi', 'Col de l\'Audzin', 'Fond', 'Haute Combe', 'Plein Sud', 'Goitschel']),
 dict(id='kitzbuehel', name='Kitzbühel', place='Tyrol, Austria', flag='AT', osm='kitzbuehel', must=['Streif', 'Streif Familienabfahrt', 'Ochsalm', 'Kampen'],
      want=['Selboden', 'Powder Heaven', 'Fleck', 'Asten', 'Kaser', 'Melkalm', 'Hahnenkamm', 'Ganslernhang', 'Kapellenabfahrt', 'Hagstein']),
 dict(id='whistler', name='Whistler', place='British Columbia, Canada', flag='CA', osm='whistler', must=['Peak to Creek', 'Dave Murray Downhill', "Franz's", 'Harmony Ridge'],
      want=['Highway 86', 'Burnt Stew Trail', "Jeff's Ode To Joy", 'Bear Paw', 'Ptarmigan', "Seppo's", "Dusty's Descent", 'Upper Peak to Creek', 'Whistler Bowl', 'Encore Ridge', 'Ego Bowl', 'Insanity']),
 dict(id='zermatt', name='Zermatt', place='Valais, Switzerland', flag='CH', osm='zermatt', must=['Obere National', 'Kelle', 'Chamois', 'Fluhalp', 'White Hare'],
      want=['Triftji', 'Stockhorn', 'Grieschumme', 'Gornergrat', 'Hohtälli', 'Rotweng', 'Riffelhorn', 'Downhill', 'Berter']),
 dict(id='verbier', name='Verbier', place='Valais, Switzerland', flag='CH', osm='verbier', must=['Mont-Fort', 'Attelas', 'Mt-Gelé - Chaux'],
      want=['Gentianes - La Chaux', 'Gentianes - Tortin', 'Creblet', 'FIS', 'Combe', 'Les Profs', 'Hattey', 'Fontanet', 'Les Otanes', 'La Chaux', 'Lac', 'Le Rouge', 'Col des Mines']),
 dict(id='jackson', name='Jackson Hole', place='Wyoming, USA', flag='US', osm='jackson', must=["Corbet's Couloir", 'Gros Ventre', 'South Hoback', 'Rendezvous Trail', "St John's"],
      want=['Rendezvous Bowl', 'North Hoback', 'Rock Springs Bowl', 'S&S Couloir', 'Lower Sublette Ridge', 'Sundance', 'Tower Three Chute', 'Alta 1', 'Dicks Ditch', 'Wide Open']),
 dict(id='chamonix', name='Chamonix', place='Haute-Savoie, France', flag='FR', osm='chamonix', must=['Point de vue', 'Pas du Chevre', 'Pierre à Ric', 'Bochard'],
      want=['Italian Bowl', 'Pylônes', 'La Face', 'Chamois', 'Combes', 'Blanchots', 'Arolles', 'La Trapette', 'Coqs', 'Remuaz']),
]
# Segments that are one run on the ground but carry several names in the map data.
ALIAS = {
 'kitzbuehel': {'Streif-Rennstrecke': 'Streif', 'Streif-Rennstrecke (nur während Rennen präpariert)': 'Streif'},
 'chamonix': {'Point de vue (sometimes groomed)': 'Point de vue', 'La Pierre à Ric': 'Pierre à Ric'},
 'verbier': {'Chassoure - Tortin (sometimes, rarely groomed, only this upper part)': 'Chassoure - Tortin', 'Chassoure-Tortin': 'Chassoure - Tortin'},
}
# The race line shares ground with another piste in places: borrow those pieces so the run is continuous.
BORROW = {'kitzbuehel': {'Streif': 'Streif Familienabfahrt'}}
# A drop-in that empties into another piste keeps going down it.
EXTEND = {'jackson': {"Corbet's Couloir": 'Tensleep'}}
BOX = {
 'whistler': (-123.02, 50.02, -122.84, 50.13), 'zermatt': (7.66, 45.93, 7.85, 46.05), 'chamonix': (6.80, 45.84, 7.02, 46.03),
 'niseko': (140.62, 42.82, 140.74, 42.90), 'jackson': (-110.90, 43.56, -110.80, 43.62), 'verbier': (7.18, 46.04, 7.36, 46.14),
 'valthorens': (6.53, 45.26, 6.64, 45.36), 'kitzbuehel': (12.33, 47.40, 12.45, 47.47), 'courchevel': (6.60, 45.36, 6.70, 45.44),
 'deervalley': (-111.52, 40.59, -111.43, 40.66),
}
OVERTURE_RELEASE = '2026-12-16.0'
SIZE = 5120          # metres (= studs) across the playable square
CELL = 8             # metres per height sample
N = SIZE // CELL + 1 # 641
VERT = 1.35          # height exaggeration
