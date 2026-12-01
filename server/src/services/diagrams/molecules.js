'use strict'
// Common school molecules by name → their exact SMILES. When the AI names one of these
// ("glucose"), the structure comes from this list instead of from SMILES the AI wrote
// itself, so it is always right. Every entry is parsed by RDKit in the tests.
// Names are lower-case; spaces, hyphens and "acid" spellings are handled by lookup().

const MOLECULES = {
  // Hydrocarbons
  methane: 'C', ethane: 'CC', propane: 'CCC', butane: 'CCCC', isobutane: 'CC(C)C', pentane: 'CCCCC',
  isopentane: 'CCC(C)C', neopentane: 'CC(C)(C)C', hexane: 'CCCCCC', cyclohexane: 'C1CCCCC1',
  ethene: 'C=C', ethylene: 'C=C', propene: 'CC=C', ethyne: 'C#C', acetylene: 'C#C', benzene: 'c1ccccc1',
  toluene: 'Cc1ccccc1', naphthalene: 'c1ccc2ccccc2c1',
  // Alcohols, phenols, ethers
  methanol: 'CO', ethanol: 'CCO', propanol: 'CCCO', 'propan-2-ol': 'CC(C)O', butanol: 'CCCCO',
  glycerol: 'OCC(O)CO', 'ethylene glycol': 'OCCO', phenol: 'Oc1ccccc1', 'diethyl ether': 'CCOCC', 'dimethyl ether': 'COC',
  // Carbonyls and acids
  methanal: 'C=O', formaldehyde: 'C=O', ethanal: 'CC=O', acetaldehyde: 'CC=O', propanone: 'CC(C)=O', acetone: 'CC(C)=O',
  benzaldehyde: 'O=Cc1ccccc1', 'methanoic acid': 'OC=O', 'formic acid': 'OC=O', 'ethanoic acid': 'CC(=O)O', 'acetic acid': 'CC(=O)O',
  'benzoic acid': 'OC(=O)c1ccccc1', 'oxalic acid': 'OC(=O)C(=O)O', 'citric acid': 'OC(=O)CC(O)(CC(=O)O)C(=O)O',
  'lactic acid': 'CC(O)C(=O)O', 'salicylic acid': 'OC(=O)c1ccccc1O', aspirin: 'CC(=O)Oc1ccccc1C(=O)O',
  'ethyl ethanoate': 'CCOC(C)=O', 'ethyl acetate': 'CCOC(C)=O',
  // Nitrogen and halogen compounds
  methylamine: 'CN', aniline: 'Nc1ccccc1', urea: 'NC(N)=O', chloromethane: 'CCl', chloroform: 'ClC(Cl)Cl',
  'carbon tetrachloride': 'ClC(Cl)(Cl)Cl', chlorobenzene: 'Clc1ccccc1', nitrobenzene: 'O=[N+]([O-])c1ccccc1',
  // Biomolecules
  glucose: 'OC[C@H]1OC(O)[C@H](O)[C@@H](O)[C@@H]1O', fructose: 'OC[C@@H]1O[C@@](O)(CO)[C@@H](O)[C@@H]1O',
  ribose: 'OC[C@H]1OC(O)[C@H](O)[C@@H]1O', sucrose: 'OC[C@H]1O[C@@](CO)(O[C@H]2O[C@H](CO)[C@@H](O)[C@H](O)[C@H]2O)[C@@H](O)[C@@H]1O',
  glycine: 'NCC(=O)O', alanine: 'C[C@H](N)C(=O)O',
  // Small inorganic molecules
  water: 'O', ammonia: 'N', 'carbon dioxide': 'O=C=O', 'carbon monoxide': '[C-]#[O+]', 'hydrogen peroxide': 'OO',
  'sulphuric acid': 'OS(=O)(=O)O', 'sulfuric acid': 'OS(=O)(=O)O', 'nitric acid': 'O[N+](=O)[O-]',
  'hydrogen chloride': 'Cl', 'hydrochloric acid': 'Cl', ozone: '[O-][O+]=O',
}

// "Ethanoic Acid", "propan-2-ol", " glucose " → the SMILES, or null.
function lookup(name) {
  if (typeof name !== 'string') return null
  const key = name.toLowerCase().replace(/\s+/g, ' ').trim()
  return Object.prototype.hasOwnProperty.call(MOLECULES, key) ? MOLECULES[key] : null
}

module.exports = { MOLECULES, lookup }
