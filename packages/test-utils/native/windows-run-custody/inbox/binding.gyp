{
  'variables': {'stock_vitest_observer%': 'false'},
  'targets': [{
    'target_name': 'custody_inbox',
    # The witness runs in node.exe. Keep this C11 target free of the optional C++ host-name shim.
    'win_delay_load_hook': 'false',
    'sources': ['directory-binding.c', 'private-directory.c', 'private-record.c'],
    'defines': ['NAPI_VERSION=8', '_WIN32_WINNT=0x0a00'],
    'libraries': ['Advapi32.lib', 'ntdll.lib'],
    'msvs_settings': {
      'VCCLCompilerTool': {
        'WarningLevel': 4,
        'WarnAsError': 'true',
        # Node's common.gypi adds this exact option for C++ addons.
        'AdditionalOptions!': ['-std:c++20'],
        'AdditionalOptions': ['/std:c11']
      }
    }
  }],
  'conditions': [[
    'stock_vitest_observer == "true"',
    {
      'targets': [{
        'target_name': 'stock-vitest-worker-observer',
        'type': 'executable',
        'win_delay_load_hook': 'false',
        'sources': [
          '../tests/stock-vitest-worker-observer.c',
          '../owner-pipe.c',
          '../guardian-io.c'
        ],
        'defines': ['_WIN32_WINNT=0x0a00'],
        'libraries': ['Advapi32.lib'],
        'msvs_settings': {
          'VCCLCompilerTool': {
            'WarningLevel': 4,
            'WarnAsError': 'true',
            'AdditionalOptions!': ['-std:c++20'],
            'AdditionalOptions': ['/std:c11']
          }
        }
      }]
    }
  ]]
}
