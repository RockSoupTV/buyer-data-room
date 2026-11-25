// Sections of the sales-path checklist and the Drive folder each one is read from (read-only).
// kind "project": offered in the project picker (The Hill, Wingate, Domes). kind "extra": shown
// under every project as optional extras. The checklist itself comes from manifest/projects.json
// (built by scripts/build-manifest.js). The app never calls Google Drive.
export const SECTIONS = [
  { slug: 'the-hill', kind: 'project', name: 'The Hill', account: 'brian@rocksoup.tv', driveFolderId: '1GJ4BeUUw2im4QLk42V0997GDurhrqtbX', driveFolderName: 'The Hill Data room' },
  {
    slug: 'wingate',
    kind: 'project',
    name: 'Wingate',
    account: 'brian@rocksoup.tv',
    driveFolderId: '17-6ptNWOylEr76Nti--0TD81FcvYbTON',
    driveFolderName: 'Wingate DATA Room',
    viewFolders: [
      { id: '1ToaID-zX2Zkus6ISw1G-QPA8HdmIA0qy', name: 'Wingate Data Room – General' },
      { id: '1uNW-pjZqjvfPe5yA0XruZepZdL_s2oSF', name: 'Wingate Data Room – South 20 Acres' },
      { id: '1n8sHtrrcIiJlj_wR6beVBxoyWLEvgXVn', name: 'Wingate Data Room – North 40 Acres' },
    ],
  },
  { slug: 'domes', kind: 'project', name: 'Domes', account: 'brian@rocksoup.tv', driveFolderId: '1L5kdBtm7OOkjlgff3InAmcLUgnK-4mDU', driveFolderName: 'Domes Data Room' },
  { slug: 'sheridan', kind: 'extra', name: 'Sheridan DATA ROOM', account: 'brian@rocksoup.tv', driveFolderId: '1BIk4PHmZ_BBoa9apxh2VZUHSfRX6eUjZ', driveFolderName: 'Sheridan DATA ROOM' },
  { slug: 'zyscovich', kind: 'extra', name: 'Zyscovich Data Room', account: 'rocksoupagency@gmail.com', driveFolderId: '1jH1wF-UWiBKODT0sEYVQ8dNiO_GjCbfW', driveFolderName: 'Zyscovich Data Room' },
  { slug: 'due-diligence', kind: 'extra', name: 'DUE-DILIGENCE CHECKLIST', account: 'rocksoupagency@gmail.com', driveFolderId: '1XWRrZs1ntLhfKI5aXVduPNHhXjJZANdk', driveFolderName: 'DUE-DILIGENCE CHECKLIST' },
  { slug: 'hill-logo', kind: 'extra', name: 'The hill logo', account: 'rocksoupagency@gmail.com', driveFolderId: '171Or7kDuCizKiVLb-3I2AwAb-zgJf_v5', driveFolderName: 'The hill logo' },
];
