if(NOT DEFINED INPUT)
    message(FATAL_ERROR "ValidateQss.cmake requires -DINPUT=<file>")
endif()

file(READ "${INPUT}" qss)
string(TOLOWER "${qss}" qss_lower)

if(qss_lower MATCHES "qlineargradient|qradialgradient|box-shadow")
    message(FATAL_ERROR "${INPUT}: gradients and shadows are forbidden")
endif()

if(qss_lower MATCHES "border-radius[ \t]*:[ \t]*([3-9]|[1-9][0-9]+)px")
    message(FATAL_ERROR "${INPUT}: border-radius must not exceed 2px")
endif()

message(STATUS "QSS policy passed: ${INPUT}")
